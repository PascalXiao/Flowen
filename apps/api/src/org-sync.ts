import { type Database, schema } from "@fp/db";
import {
  applyOrgSync,
  detachOrgSync,
  type FeishuConfig,
  fetchFeishuOrg,
  ORG_FILE_MAX_BYTES,
  type OrgSnapshot,
  OrgSyncError,
  orgSyncStatus,
  parseOrgFile,
  previewOrgSync,
  recordOrgSyncFailure,
  setOrgAutoSync,
} from "@fp/server";
import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { clientIp } from "./space-admin.ts";

/*
 * 组织架构同步（企业管理 · 组织架构）。规则见 @fp/server 的 org-sync.ts。只有企业管理员能用。
 * - GET  /api/org-sync           状态：飞书是否配置、自动同步开关、最近一次结果
 * - POST /api/org-sync/preview   预览改动（来源：飞书，或上传的文件内容）
 * - POST /api/org-sync/run       执行同步
 * - POST /api/org-sync/settings  开关每天自动同步
 * - POST /api/org-sync/detach    停用同步：同步来的团队变成手动团队
 */

type UserID = (headers: Headers) => Promise<string | null>;

export interface OrgSyncOptions {
  /** 飞书应用配置；没配时只能用文件导入。 */
  feishu: FeishuConfig | null;
  /** 测试时替换掉真正的网络请求。 */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

const sourceBody = z.discriminatedUnion("source", [
  z.object({ source: z.literal("feishu") }),
  z.object({ source: z.literal("file"), content: z.string().max(ORG_FILE_MAX_BYTES) }),
]);
const settingsBody = z.object({ autoSync: z.boolean() });

export function orgSyncRoutes(database: Database, userID: UserID, options: OrgSyncOptions) {
  const { db } = database;

  /** 已登录的企业管理员的 id；不是时返回错误响应。 */
  const admin = async (c: Context) => {
    const me = await userID(c.req.raw.headers);
    if (!me) return { error: c.json({ error: "未登录。" }, 401) };
    if ((await db.$count(schema.orgAdmin, eq(schema.orgAdmin.userId, me))) === 0)
      return { error: c.json({ error: "只有企业管理员可以同步组织架构。" }, 403) };
    return { me };
  };

  const fail = (c: Context, error: unknown) => {
    if (error instanceof OrgSyncError) return c.json({ error: error.message }, error.status);
    throw error;
  };

  const snapshotFrom = async (body: z.output<typeof sourceBody>): Promise<OrgSnapshot> => {
    if (body.source === "file") return parseOrgFile(body.content);
    if (!options.feishu) throw new OrgSyncError(409, "还没有配置飞书应用，请先用文件导入，或在部署时配置飞书应用。");
    return fetchFeishuOrg(options.feishu, options.fetch);
  };

  const parse = async (c: Context) => {
    const parsed = sourceBody.safeParse(await c.req.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  };

  return new Hono()
    .get("/api/org-sync", async (c) => {
      const { me, error } = await admin(c);
      if (!me) return error;
      return c.json(await orgSyncStatus(db, !!options.feishu));
    })
    .post("/api/org-sync/preview", async (c) => {
      const { me, error } = await admin(c);
      if (!me) return error;
      const body = await parse(c);
      if (!body) return c.json({ error: "参数不对。" }, 400);
      try {
        return c.json(await previewOrgSync(db, await snapshotFrom(body)));
      } catch (e) {
        return fail(c, e);
      }
    })
    .post("/api/org-sync/run", async (c) => {
      const { me, error } = await admin(c);
      if (!me) return error;
      const body = await parse(c);
      if (!body) return c.json({ error: "参数不对。" }, 400);
      try {
        const snapshot = await snapshotFrom(body);
        const ip = clientIp(c.req.raw.headers);
        return c.json(await db.transaction((tx) => applyOrgSync(tx, snapshot, body.source, me, ip)));
      } catch (e) {
        if (e instanceof OrgSyncError) await recordOrgSyncFailure(db, body.source, me, e.message);
        return fail(c, e);
      }
    })
    .post("/api/org-sync/settings", async (c) => {
      const { me, error } = await admin(c);
      if (!me) return error;
      const parsed = settingsBody.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "参数不对。" }, 400);
      if (parsed.data.autoSync && !options.feishu) return c.json({ error: "自动同步要先在部署时配置飞书应用。" }, 409);
      await db.transaction((tx) => setOrgAutoSync(tx, parsed.data.autoSync, me, clientIp(c.req.raw.headers)));
      return c.json({ ok: true });
    })
    .post("/api/org-sync/detach", async (c) => {
      const { me, error } = await admin(c);
      if (!me) return error;
      const teams = await db.transaction((tx) => detachOrgSync(tx, me, clientIp(c.req.raw.headers)));
      return c.json({ teams });
    });
}
