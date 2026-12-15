import type { Database } from "@fp/db";
import {
  canDecideJoin,
  decideJoin,
  JOIN_REASON_MAX,
  JoinError,
  joinRequestSpace,
  joinRequests,
  joinStatus,
  requestJoin,
} from "@fp/server";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { clientIp } from "./space-admin.ts";

/*
 * 申请加入空间。规则见 @fp/server 的 space-join.ts。
 * - 申请人：查看状态、提交申请。
 * - 审批人和空间管理员：查看申请、同意、拒绝。
 */

type UserID = (headers: Headers) => Promise<string | null>;

const requestBody = z.object({ reason: z.string().max(JOIN_REASON_MAX * 2) });

function fail(c: Context, error: unknown) {
  if (error instanceof JoinError) return c.json({ error: error.message }, error.status);
  throw error;
}

export function spaceJoinRoutes(database: Database, userID: UserID) {
  const { db } = database;

  const decide = (approve: boolean) => async (c: Context) => {
    const me = await userID(c.req.raw.headers);
    if (!me) return c.json({ error: "未登录。" }, 401);
    const requestId = c.req.param("requestId") ?? "";
    const spaceId = await joinRequestSpace(db, requestId);
    if (!spaceId) return c.json({ error: "申请不存在。" }, 404);
    if (!(await canDecideJoin(db, spaceId, me)))
      return c.json({ error: "只有审批人和空间管理员可以处理加入申请。" }, 403);
    try {
      await db.transaction((tx) => decideJoin(tx, requestId, me, approve, clientIp(c.req.raw.headers)));
      return c.json({ ok: true });
    } catch (error) {
      return fail(c, error);
    }
  };

  return new Hono()
    .get("/api/spaces/:spaceId/join", async (c) => {
      const me = await userID(c.req.raw.headers);
      if (!me) return c.json({ error: "未登录。" }, 401);
      const status = await joinStatus(db, c.req.param("spaceId"), me);
      if (!status) return c.json({ error: "空间不存在。" }, 404);
      return c.json(status);
    })
    .post("/api/spaces/:spaceId/join", async (c) => {
      const me = await userID(c.req.raw.headers);
      if (!me) return c.json({ error: "未登录。" }, 401);
      const parsed = requestBody.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "请填写申请理由。" }, 400);
      try {
        const result = await db.transaction((tx) =>
          requestJoin(tx, c.req.param("spaceId"), me, parsed.data.reason, clientIp(c.req.raw.headers)),
        );
        return c.json(result);
      } catch (error) {
        return fail(c, error);
      }
    })
    .get("/api/spaces/:spaceId/join-requests", async (c) => {
      const me = await userID(c.req.raw.headers);
      if (!me) return c.json({ error: "未登录。" }, 401);
      const spaceId = c.req.param("spaceId");
      if (!(await canDecideJoin(db, spaceId, me)))
        return c.json({ error: "只有审批人和空间管理员可以查看加入申请。" }, 403);
      return c.json(await joinRequests(db, spaceId));
    })
    .post("/api/space-join-requests/:requestId/approve", decide(true))
    .post("/api/space-join-requests/:requestId/reject", decide(false));
}
