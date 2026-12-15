import { randomUUID } from "node:crypto";
import { type Database, type Executor, schema, type Tx } from "@fp/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { writeAudit } from "./audit.ts";

/*
 * 组织架构同步：把企业的部门同步成团队（source = org），部门里的人按邮箱对上 Flowen 的账号成为团队成员。
 * - 数据来源：飞书通讯录（部署时配飞书自建应用的 App ID 和 App Secret），或企业管理员上传的文件
 *   （CSV：姓名、邮箱、部门路径；或 JSON：部门列表和人员列表）。
 * - 同步只动同步来的团队：新部门建团队，改名、换上级、增减成员跟着部门走，部门没了团队就删掉。
 *   手动建的团队不动。团队的描述、管理员、可用空间是 Flowen 自己的设置，同步不覆盖。
 * - 邮箱对不上的人不会自动建账号，记在结果里；他们注册 Flowen 后，下次同步就会加进团队。
 * - 一次没读到任何部门时不改动（多半是权限没开），免得把同步来的团队全删了。
 * - 先「预览」算出改动，确认后再「同步」；飞书来源可以开每天自动同步（worker 整点时钟顺带执行）。
 */

export interface OrgDepartment {
  /** 部门在组织架构里的 id，同步时用它认团队。 */
  id: string;
  name: string;
  /** 上级部门 id；顶层部门为 null。 */
  parentId: string | null;
  order?: number;
  /** 部门负责人的邮箱：新建团队时，对得上就设为团队管理员。 */
  leaderEmail?: string | null;
}

export interface OrgPerson {
  name: string;
  email: string | null;
  /** 直属的部门（不含上级部门；上级团队本来就包含下级团队的成员）。 */
  departmentIds: string[];
}

export interface OrgSnapshot {
  departments: OrgDepartment[];
  people: OrgPerson[];
}

export type OrgSource = "feishu" | "file";

export class OrgSyncError extends Error {
  readonly status: 400 | 403 | 409 | 502;
  constructor(status: 400 | 403 | 409 | 502, message: string) {
    super(message);
    this.status = status;
  }
}

/** 预览和同步结果里列出来的没对上的人，最多这么多。 */
const UNMATCHED_LIST_MAX = 200;

export interface OrgSyncPlan {
  created: { externalId: string; name: string }[];
  renamed: { id: string; from: string; to: string }[];
  moved: { id: string; name: string }[];
  removed: { id: string; name: string }[];
  /** 成员有变化的团队数，以及一共加了多少人次、移出多少人次。 */
  membersChanged: number;
  membersAdded: number;
  membersRemoved: number;
  departments: number;
  people: number;
  /** 对上了 Flowen 账号的人。 */
  matched: number;
  /** 有邮箱但还没注册 Flowen 的人；没有邮箱的人单独计数。 */
  unmatched: { name: string; email: string }[];
  unmatchedTotal: number;
  noEmail: number;
}

interface CurrentTeam {
  id: string;
  name: string;
  source: string;
  externalId: string | null;
  parentIds: string[];
  members: string[];
}

interface PlannedTeam {
  externalId: string;
  /** 已有团队的 id；新建的为 null。 */
  id: string | null;
  name: string;
  parentExternalId: string | null;
  members: string[];
  admins: string[];
  sort: number;
}

const normEmail = (email: string | null | undefined) => email?.trim().toLowerCase() || null;

/**
 * 整理快照：去掉重复和没名字的部门，上级不在快照里的当作顶层，打断上下级的环。
 * 返回按上下级排好序的部门（上级在前）。
 */
export function normalizeSnapshot(snapshot: OrgSnapshot): OrgSnapshot {
  const byId = new Map<string, OrgDepartment>();
  for (const d of snapshot.departments) {
    const id = String(d.id ?? "").trim();
    const name = String(d.name ?? "").trim();
    if (!id || !name || byId.has(id)) continue;
    byId.set(id, { ...d, id, name: name.slice(0, 60), parentId: d.parentId ? String(d.parentId) : null });
  }
  for (const d of byId.values()) if (d.parentId && (d.parentId === d.id || !byId.has(d.parentId))) d.parentId = null;
  // 打断环：沿上级往上走，走回自己就把自己变成顶层
  for (const d of byId.values()) {
    const seen = new Set([d.id]);
    let cur = d.parentId;
    while (cur) {
      if (seen.has(cur)) {
        d.parentId = null;
        break;
      }
      seen.add(cur);
      cur = byId.get(cur)?.parentId ?? null;
    }
  }
  const depth = (d: OrgDepartment) => {
    let n = 0;
    for (let cur = d.parentId; cur; cur = byId.get(cur)?.parentId ?? null) n++;
    return n;
  };
  const departments = [...byId.values()].sort(
    (a, b) => depth(a) - depth(b) || (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, "zh-CN"),
  );
  const people = snapshot.people
    .map((p) => ({
      name: String(p.name ?? "").trim(),
      email: normEmail(p.email),
      departmentIds: [...new Set((p.departmentIds ?? []).map(String))].filter((id) => byId.has(id)),
    }))
    .filter((p) => p.name || p.email);
  return { departments, people };
}

/**
 * 算出同步要做的改动。teams 是现在所有的团队（含手动的，用来避开重名）；users 是 Flowen 的账号。
 * 团队名称要唯一：两个部门同名、或和手动团队同名时，在后面加上级部门名区分，还重名再加序号。
 */
export function planOrgSync(
  input: OrgSnapshot,
  teams: readonly CurrentTeam[],
  users: readonly { id: string; email: string }[],
): { plan: OrgSyncPlan; targets: PlannedTeam[] } {
  const snapshot = normalizeSnapshot(input);
  if (snapshot.departments.length === 0)
    throw new OrgSyncError(400, "没有读到任何部门，没有做改动。请检查通讯录权限或导入的文件。");

  const userByEmail = new Map(users.map((u) => [u.email.trim().toLowerCase(), u.id]));
  const byExternal = new Map(teams.filter((t) => t.externalId).map((t) => [t.externalId as string, t]));
  const deptById = new Map(snapshot.departments.map((d) => [d.id, d]));

  // 成员
  const membersOf = new Map<string, Set<string>>();
  const unmatched: { name: string; email: string }[] = [];
  let matched = 0;
  let noEmail = 0;
  const seenPeople = new Set<string>();
  for (const p of snapshot.people) {
    const key = p.email ?? `name:${p.name}`;
    const userId = p.email ? userByEmail.get(p.email) : undefined;
    if (!seenPeople.has(key)) {
      seenPeople.add(key);
      if (!p.email) noEmail++;
      else if (userId) matched++;
      else unmatched.push({ name: p.name, email: p.email });
    }
    if (!userId) continue;
    for (const d of p.departmentIds) {
      if (!membersOf.has(d)) membersOf.set(d, new Set());
      membersOf.get(d)?.add(userId);
    }
  }

  // 名称：先占住不参与同步的团队的名字，再按上下级顺序给部门起名
  const taken = new Set(teams.filter((t) => !t.externalId || !deptById.has(t.externalId)).map((t) => t.name));
  const nameCount = new Map<string, number>();
  for (const d of snapshot.departments) nameCount.set(d.name, (nameCount.get(d.name) ?? 0) + 1);
  const nameOf = new Map<string, string>();
  for (const d of snapshot.departments) {
    const parent = d.parentId ? deptById.get(d.parentId)?.name : null;
    let name = d.name;
    if (((nameCount.get(name) ?? 0) > 1 || taken.has(name)) && parent) name = `${d.name}（${parent}）`;
    if (taken.has(name)) {
      let i = 2;
      while (taken.has(`${name} ${i}`)) i++;
      name = `${name} ${i}`;
    }
    taken.add(name);
    nameOf.set(d.id, name);
  }

  const targets: PlannedTeam[] = snapshot.departments.map((d, sort) => {
    const leader = normEmail(d.leaderEmail);
    const leaderId = leader ? userByEmail.get(leader) : undefined;
    return {
      externalId: d.id,
      id: byExternal.get(d.id)?.id ?? null,
      name: nameOf.get(d.id) ?? d.name,
      parentExternalId: d.parentId,
      members: [...(membersOf.get(d.id) ?? [])].sort(),
      admins: leaderId ? [leaderId] : [],
      sort,
    };
  });

  const plan: OrgSyncPlan = {
    created: [],
    renamed: [],
    moved: [],
    removed: [],
    membersChanged: 0,
    membersAdded: 0,
    membersRemoved: 0,
    departments: snapshot.departments.length,
    people: seenPeople.size,
    matched,
    unmatched: unmatched.slice(0, UNMATCHED_LIST_MAX),
    unmatchedTotal: unmatched.length,
    noEmail,
  };
  for (const t of targets) {
    const current = t.id ? teams.find((x) => x.id === t.id) : undefined;
    if (!current) {
      plan.created.push({ externalId: t.externalId, name: t.name });
      if (t.members.length) {
        plan.membersChanged++;
        plan.membersAdded += t.members.length;
      }
      continue;
    }
    if (current.name !== t.name) plan.renamed.push({ id: current.id, from: current.name, to: t.name });
    const parentId = t.parentExternalId ? byExternal.get(t.parentExternalId)?.id : null;
    const wantParents = t.parentExternalId ? (parentId ? [parentId] : ["(new)"]) : [];
    if (current.source !== "org" || current.parentIds.join() !== wantParents.join())
      plan.moved.push({ id: current.id, name: t.name });
    const have = new Set(current.members);
    const want = new Set(t.members);
    const added = t.members.filter((m) => !have.has(m)).length;
    const removed = current.members.filter((m) => !want.has(m)).length;
    if (added || removed) {
      plan.membersChanged++;
      plan.membersAdded += added;
      plan.membersRemoved += removed;
    }
  }
  for (const t of teams)
    if (t.source === "org" && t.externalId && !deptById.has(t.externalId))
      plan.removed.push({ id: t.id, name: t.name });
  return { plan, targets };
}

async function currentTeams(db: Executor): Promise<CurrentTeam[]> {
  const teams = await db.select().from(schema.team);
  const members = await db.select().from(schema.teamMember);
  return teams.map((t) => ({
    id: t.id,
    name: t.name,
    source: t.source,
    externalId: t.externalId,
    parentIds: t.parentIds,
    members: members
      .filter((m) => m.teamId === t.id)
      .map((m) => m.userId)
      .sort(),
  }));
}

async function allUsers(db: Executor) {
  return db.select({ id: schema.user.id, email: schema.user.email }).from(schema.user);
}

/** 只算不改：企业管理页「预览」用。 */
export async function previewOrgSync(db: Executor, snapshot: OrgSnapshot): Promise<OrgSyncPlan> {
  return planOrgSync(snapshot, await currentTeams(db), await allUsers(db)).plan;
}

/** 摘要：存进同步结果、写审计日志、页面上显示（不含没对上的人的名单以外的个人信息）。 */
function summary(plan: OrgSyncPlan) {
  return {
    departments: plan.departments,
    people: plan.people,
    matched: plan.matched,
    created: plan.created.length,
    renamed: plan.renamed.length,
    moved: plan.moved.length,
    removed: plan.removed.length,
    membersChanged: plan.membersChanged,
    membersAdded: plan.membersAdded,
    membersRemoved: plan.membersRemoved,
    unmatchedTotal: plan.unmatchedTotal,
    noEmail: plan.noEmail,
  };
}

/**
 * 按快照同步团队，在调用方的事务里执行。actor 为 null 表示自动同步。
 * 返回这次的改动；同时更新 org_sync 里的最近一次结果。
 */
export async function applyOrgSync(
  tx: Tx,
  snapshot: OrgSnapshot,
  source: OrgSource,
  actor: string | null,
  ip?: string | null,
): Promise<OrgSyncPlan> {
  const teams = await currentTeams(tx);
  const { plan, targets } = planOrgSync(snapshot, teams, await allUsers(tx));
  const createdBy =
    actor ?? (await tx.select({ userId: schema.orgAdmin.userId }).from(schema.orgAdmin).limit(1))[0]?.userId;
  if (!createdBy) throw new OrgSyncError(409, "还没有企业管理员，不能同步组织架构。");

  // 1. 先建新团队、改名（上级稍后统一设，免得新团队之间互相引用不到）
  const idOf = new Map<string, string>();
  const now = new Date();
  for (const t of targets) {
    if (t.id) {
      idOf.set(t.externalId, t.id);
      await tx.update(schema.team).set({ name: t.name, source: "org", sort: t.sort }).where(eq(schema.team.id, t.id));
      continue;
    }
    const id = randomUUID();
    idOf.set(t.externalId, id);
    await tx.insert(schema.team).values({
      id,
      name: t.name,
      source: "org",
      externalId: t.externalId,
      parentIds: [],
      admins: t.admins,
      spaceIds: null,
      sort: t.sort,
      createdBy,
      createdAt: now,
    });
  }
  // 2. 上级
  for (const t of targets) {
    const parent = t.parentExternalId ? idOf.get(t.parentExternalId) : undefined;
    await tx
      .update(schema.team)
      .set({ parentIds: parent ? [parent] : [] })
      .where(eq(schema.team.id, idOf.get(t.externalId) as string));
  }
  // 3. 成员
  for (const t of targets) {
    const id = idOf.get(t.externalId) as string;
    const have = new Set(teams.find((x) => x.id === id)?.members ?? []);
    const want = new Set(t.members);
    const removed = [...have].filter((u) => !want.has(u));
    const added = t.members.filter((u) => !have.has(u));
    if (removed.length)
      await tx
        .delete(schema.teamMember)
        .where(and(eq(schema.teamMember.teamId, id), inArray(schema.teamMember.userId, removed)));
    if (added.length)
      await tx.insert(schema.teamMember).values(added.map((userId) => ({ teamId: id, userId, createdAt: now })));
  }
  // 4. 部门没了的团队：删掉，手动团队里挂在它下面的不再挂
  if (plan.removed.length) {
    const gone = new Set(plan.removed.map((r) => r.id));
    for (const t of teams)
      if (!gone.has(t.id) && t.parentIds.some((p) => gone.has(p)))
        await tx
          .update(schema.team)
          .set({ parentIds: t.parentIds.filter((p) => !gone.has(p)) })
          .where(eq(schema.team.id, t.id));
    await tx.delete(schema.team).where(inArray(schema.team.id, [...gone]));
  }

  const result = { ...summary(plan), unmatched: plan.unmatched };
  await saveLastRun(tx, { source, actor, result });
  await writeAudit(tx, {
    actor,
    action: "org.sync",
    targetName: source === "feishu" ? "飞书通讯录" : "文件导入",
    detail: summary(plan),
    ip: ip ?? null,
  });
  return plan;
}

const SETTINGS_ID = "org";

async function saveLastRun(
  tx: Executor,
  run: { source: OrgSource; actor: string | null; result: Record<string, unknown> },
) {
  const values = { lastRunAt: new Date(), lastRunBy: run.actor, lastSource: run.source, lastResult: run.result };
  await tx
    .insert(schema.orgSync)
    .values({ id: SETTINGS_ID, ...values })
    .onConflictDoUpdate({ target: schema.orgSync.id, set: values });
}

/** 同步失败也记下来，页面上能看到原因。 */
export async function recordOrgSyncFailure(db: Executor, source: OrgSource, actor: string | null, message: string) {
  await saveLastRun(db, { source, actor, result: { error: message } });
}

export interface OrgSyncStatus {
  feishuConfigured: boolean;
  autoSync: boolean;
  syncedTeams: number;
  lastRun: {
    at: string;
    by: string | null;
    byName: string | null;
    source: string | null;
    result: Record<string, unknown> | null;
  } | null;
}

export async function orgSyncStatus(db: Executor, feishuConfigured: boolean): Promise<OrgSyncStatus> {
  const [row] = await db.select().from(schema.orgSync).where(eq(schema.orgSync.id, SETTINGS_ID));
  const synced = await db.$count(schema.team, eq(schema.team.source, "org"));
  let byName: string | null = null;
  if (row?.lastRunBy) {
    const [u] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, row.lastRunBy));
    byName = u?.name ?? null;
  }
  return {
    feishuConfigured,
    autoSync: row?.autoSync ?? false,
    syncedTeams: synced,
    lastRun: row?.lastRunAt
      ? {
          at: row.lastRunAt.toISOString(),
          by: row.lastRunBy,
          byName,
          source: row.lastSource,
          result: row.lastResult ?? null,
        }
      : null,
  };
}

export async function setOrgAutoSync(tx: Tx, autoSync: boolean, actor: string, ip?: string | null) {
  await tx
    .insert(schema.orgSync)
    .values({ id: SETTINGS_ID, autoSync })
    .onConflictDoUpdate({ target: schema.orgSync.id, set: { autoSync } });
  await writeAudit(tx, { actor, action: "org.syncSettings", detail: { autoSync }, ip: ip ?? null });
}

/**
 * 停用同步：同步来的团队都变成手动团队（之后可以手动改），关掉自动同步。
 * externalId 留着：以后再同步时还能认回这些团队，不会重复建。
 */
export async function detachOrgSync(tx: Tx, actor: string, ip?: string | null): Promise<number> {
  const rows = await tx
    .update(schema.team)
    .set({ source: "manual" })
    .where(eq(schema.team.source, "org"))
    .returning({ id: schema.team.id });
  // 没有管理员的团队，交给停用的人管
  for (const t of await tx.select().from(schema.team).where(isNotNull(schema.team.externalId)))
    if (t.admins.length === 0)
      await tx
        .update(schema.team)
        .set({ admins: [actor] })
        .where(eq(schema.team.id, t.id));
  await tx
    .insert(schema.orgSync)
    .values({ id: SETTINGS_ID, autoSync: false })
    .onConflictDoUpdate({ target: schema.orgSync.id, set: { autoSync: false } });
  await writeAudit(tx, { actor, action: "org.syncDetach", detail: { teams: rows.length }, ip: ip ?? null });
  return rows.length;
}

/** 自动同步：开了而且离上次同步超过 23 小时才执行。返回是否执行了。 */
export async function dueForAutoSync(db: Executor, now = Date.now()): Promise<boolean> {
  const [row] = await db.select().from(schema.orgSync).where(eq(schema.orgSync.id, SETTINGS_ID));
  if (!row?.autoSync) return false;
  return !row.lastRunAt || now - row.lastRunAt.getTime() > 23 * 3600 * 1000;
}

/**
 * worker 整点时钟顺带调用：配了飞书、开了自动同步、离上次超过 23 小时，就从飞书同步一次。
 * 出错只记在同步结果里，不影响时钟的其他工作。
 */
export async function runAutoOrgSync(
  database: Database,
  fetchSnapshot: (() => Promise<OrgSnapshot>) | null,
): Promise<boolean> {
  const { db } = database;
  if (!fetchSnapshot || !(await dueForAutoSync(db))) return false;
  try {
    const snapshot = await fetchSnapshot();
    await db.transaction((tx) => applyOrgSync(tx, snapshot, "feishu", null));
  } catch (error) {
    await recordOrgSyncFailure(db, "feishu", null, error instanceof Error ? error.message : String(error));
  }
  return true;
}
