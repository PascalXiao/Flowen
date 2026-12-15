import { type OrgDepartment, type OrgPerson, type OrgSnapshot, OrgSyncError } from "./org-sync.ts";

/*
 * 组织架构的两种来源，都转成 OrgSnapshot 交给 org-sync.ts。
 *
 * 1. 文件导入（企业管理员上传）：
 *    - CSV：表头含「姓名」「邮箱」「部门」（也认 name、email、department）。部门写完整路径，用 / 分级，
 *      一个人在多个部门时用 ; 分开，例如「研发中心/前端组;产品部」。部门按路径认，同一路径是同一个部门。
 *    - JSON：{ "departments": [{ "id", "name", "parentId" }], "people": [{ "name", "email", "departmentIds" }] }。
 *
 * 2. 飞书通讯录：部署时配飞书自建应用（环境变量 FEISHU_APP_ID、FEISHU_APP_SECRET，海外 Lark 再配
 *    FEISHU_BASE_URL=https://open.larksuite.com）。应用要开通读取通讯录的权限（部门、用户基本信息、邮箱），
 *    通讯录权限范围设为要同步的部门。用公开的开放接口：
 *    - POST /open-apis/auth/v3/tenant_access_token/internal 换应用的访问凭证；
 *    - GET  /open-apis/contact/v3/departments/0/children?fetch_child=true 取所有部门；
 *    - GET  /open-apis/contact/v3/users/find_by_department 逐个部门取直属的人（含根部门 0）。
 *    已离职的人和已删除的部门跳过；邮箱优先用企业邮箱。
 */

export const ORG_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** 解析一行 CSV（支持双引号转义），分隔符是逗号或制表符。 */
function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** 按行切开，引号里的换行不算。 */
function csvLines(text: string): string[] {
  const lines: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if ((ch === "\n" || ch === "\r") && !quoted) {
      if (cur.trim()) lines.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) lines.push(cur);
  return lines;
}

const HEADERS = {
  name: ["姓名", "名字", "name"],
  email: ["邮箱", "企业邮箱", "email", "e-mail", "mail"],
  department: ["部门", "所属部门", "department", "departments", "dept"],
};

function parseCsv(text: string): OrgSnapshot {
  const lines = csvLines(text);
  if (lines.length < 2) throw new OrgSyncError(400, "文件里没有数据：第一行是表头，下面每行一个人。");
  const first = lines[0] as string;
  const sep = first.includes("\t") && !first.includes(",") ? "\t" : ",";
  const header = splitCsvLine(first, sep).map((h) => h.toLowerCase());
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const iName = col(HEADERS.name);
  const iEmail = col(HEADERS.email);
  const iDept = col(HEADERS.department);
  if (iDept < 0 || (iName < 0 && iEmail < 0))
    throw new OrgSyncError(400, "没认出表头：需要「姓名」「邮箱」「部门」三列（也可以写 name、email、department）。");

  const departments = new Map<string, OrgDepartment>();
  const addPath = (path: string): string | null => {
    const parts = path
      .split(/[/／]/)
      .map((p) => p.trim())
      .filter(Boolean);
    let parent: string | null = null;
    for (let i = 0; i < parts.length; i++) {
      const id = `path:${parts.slice(0, i + 1).join("/")}`;
      if (!departments.has(id))
        departments.set(id, { id, name: parts[i] as string, parentId: parent, order: departments.size });
      parent = id;
    }
    return parent;
  };
  const people: OrgPerson[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line, sep);
    const deptIds = (cells[iDept] ?? "")
      .split(/[;；|]/)
      .map((p) => addPath(p))
      .filter((id): id is string => !!id);
    people.push({
      name: iName >= 0 ? (cells[iName] ?? "") : "",
      email: iEmail >= 0 ? cells[iEmail] || null : null,
      departmentIds: deptIds,
    });
  }
  return { departments: [...departments.values()], people };
}

function parseJson(text: string): OrgSnapshot {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new OrgSyncError(400, "JSON 格式不对。");
  }
  const obj = (data ?? {}) as { departments?: unknown; people?: unknown; members?: unknown };
  if (!Array.isArray(obj.departments)) throw new OrgSyncError(400, "JSON 里要有 departments 部门列表。");
  const rawPeople = Array.isArray(obj.people) ? obj.people : Array.isArray(obj.members) ? obj.members : [];
  const departments = (obj.departments as Record<string, unknown>[]).map((d, i) => ({
    id: String(d.id ?? ""),
    name: String(d.name ?? ""),
    parentId: d.parentId == null || d.parentId === "" || d.parentId === "0" ? null : String(d.parentId),
    order: typeof d.order === "number" ? d.order : i,
    leaderEmail: typeof d.leaderEmail === "string" ? d.leaderEmail : null,
  }));
  const people = (rawPeople as Record<string, unknown>[]).map((p) => ({
    name: String(p.name ?? ""),
    email: typeof p.email === "string" ? p.email : null,
    departmentIds: Array.isArray(p.departmentIds) ? p.departmentIds.map(String) : [],
  }));
  return { departments, people };
}

/** 解析上传的组织架构文件（CSV 或 JSON）。 */
export function parseOrgFile(text: string): OrgSnapshot {
  if (text.length > ORG_FILE_MAX_BYTES) throw new OrgSyncError(400, "文件太大，最多 5 MB。");
  const body = text.replace(/^﻿/, "").trim();
  if (!body) throw new OrgSyncError(400, "文件是空的。");
  return body.startsWith("{") ? parseJson(body) : parseCsv(body);
}

export interface FeishuConfig {
  appId: string;
  appSecret: string;
  baseUrl: string;
}

/** 从环境变量读飞书应用配置；没配齐就返回 null（企业管理页显示「未配置」）。 */
export function feishuConfigFromEnv(env: Record<string, string | undefined> = process.env): FeishuConfig | null {
  const appId = env.FEISHU_APP_ID?.trim();
  const appSecret = env.FEISHU_APP_SECRET?.trim();
  if (!appId || !appSecret) return null;
  return { appId, appSecret, baseUrl: (env.FEISHU_BASE_URL?.trim() || "https://open.feishu.cn").replace(/\/+$/, "") };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** 一次同步最多发这么多个请求，防止通讯录异常时一直翻页。 */
const MAX_REQUESTS = 5000;

interface FeishuEnvelope<T> {
  code: number;
  msg?: string;
  data?: T;
}

interface FeishuPage<T> {
  items?: T[];
  has_more?: boolean;
  page_token?: string;
}

interface FeishuDepartment {
  name?: string;
  open_department_id?: string;
  parent_department_id?: string;
  order?: string | number;
  leader_user_id?: string;
  status?: { is_deleted?: boolean };
}

interface FeishuUser {
  open_id?: string;
  name?: string;
  email?: string;
  enterprise_email?: string;
  department_ids?: string[];
  status?: { is_resigned?: boolean };
}

/** 从飞书通讯录读组织架构。fetchFn 方便测试时替换。 */
export async function fetchFeishuOrg(config: FeishuConfig, fetchFn: Fetch = fetch): Promise<OrgSnapshot> {
  let requests = 0;
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    if (++requests > MAX_REQUESTS) throw new OrgSyncError(502, "飞书通讯录太大或翻页异常，已停止。");
    let res: Response;
    try {
      res = await fetchFn(`${config.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new OrgSyncError(502, "连不上飞书开放平台，请检查服务器网络。");
    }
    let body: FeishuEnvelope<T> & { tenant_access_token?: string };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new OrgSyncError(502, `飞书开放平台返回了无法识别的内容（HTTP ${res.status}）。`);
    }
    if (body.code !== 0) throw new OrgSyncError(502, `飞书返回错误：${body.msg ?? "未知错误"}（${body.code}）`);
    return (path.includes("tenant_access_token") ? body : body.data) as T;
  };

  const auth = await call<{ tenant_access_token?: string }>("/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
  });
  const token = auth.tenant_access_token;
  if (!token) throw new OrgSyncError(502, "没拿到飞书的访问凭证，请检查 App ID 和 App Secret。");
  const headers = { authorization: `Bearer ${token}` };

  const all = async <T>(path: string, params: Record<string, string>): Promise<T[]> => {
    const out: T[] = [];
    let pageToken = "";
    do {
      const qs = new URLSearchParams({ ...params, page_size: "50", ...(pageToken ? { page_token: pageToken } : {}) });
      const page = await call<FeishuPage<T>>(`${path}?${qs}`, { headers });
      out.push(...(page?.items ?? []));
      pageToken = page?.has_more ? (page.page_token ?? "") : "";
    } while (pageToken);
    return out;
  };

  const ids = { department_id_type: "open_department_id", user_id_type: "open_id" };
  const rawDepts = await all<FeishuDepartment>("/open-apis/contact/v3/departments/0/children", {
    ...ids,
    fetch_child: "true",
  });
  const depts = rawDepts.filter((d) => d.open_department_id && d.name && !d.status?.is_deleted);

  const users = new Map<string, FeishuUser & { departments: Set<string> }>();
  for (const deptId of ["0", ...depts.map((d) => d.open_department_id as string)]) {
    const items = await all<FeishuUser>("/open-apis/contact/v3/users/find_by_department", {
      ...ids,
      department_id: deptId,
    });
    for (const u of items) {
      if (!u.open_id || u.status?.is_resigned) continue;
      const existing = users.get(u.open_id) ?? { ...u, departments: new Set<string>() };
      for (const d of u.department_ids ?? [deptId]) existing.departments.add(d);
      users.set(u.open_id, existing);
    }
  }

  const emailOf = (u: FeishuUser | undefined) => u?.enterprise_email || u?.email || null;
  return {
    departments: depts.map((d, i) => ({
      id: d.open_department_id as string,
      name: d.name as string,
      parentId: d.parent_department_id && d.parent_department_id !== "0" ? d.parent_department_id : null,
      order: Number(d.order ?? i) || i,
      leaderEmail: d.leader_user_id ? emailOf(users.get(d.leader_user_id)) : null,
    })),
    people: [...users.values()].map((u) => ({
      name: u.name ?? "",
      email: emailOf(u),
      departmentIds: [...u.departments].filter((d) => d !== "0"),
    })),
  };
}
