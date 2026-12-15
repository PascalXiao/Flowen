import { type Database, schema } from "@fp/db";
import { deleteSpace, purgeSpace, restoreSpace, spaceTrash } from "@fp/server";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { BlobStore } from "./blobs.ts";
import { clientIp } from "./space-admin.ts";

/*
 * 删除空间、撤销删除、彻底删除和企业的空间回收站。规则见 @fp/server 的 space-trash.ts。
 * - 删除、撤销：空间管理员或企业管理员；删除要带上空间名确认。
 * - 彻底删除、查看空间回收站：企业管理员。
 */

type UserID = (headers: Headers) => Promise<string | null>;

const deleteBody = z.object({ name: z.string() });

export function spaceTrashRoutes(database: Database, blobs: BlobStore, userID: UserID) {
  const { db } = database;

  const isOrgAdmin = async (userId: string) =>
    (await db.$count(schema.orgAdmin, eq(schema.orgAdmin.userId, userId))) > 0;
  /** 空间管理员或企业管理员才能删除和撤销；返回空间（不存在时为 undefined）。 */
  const managed = async (spaceId: string, userId: string) => {
    const [space] = await db
      .select({ name: schema.space.name, deletedAt: schema.space.deletedAt })
      .from(schema.space)
      .where(eq(schema.space.id, spaceId));
    if (!space) return { space };
    const [member] = await db
      .select({ role: schema.spaceMember.role })
      .from(schema.spaceMember)
      .where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, userId)));
    return { space, allowed: member?.role === "admin" || (await isOrgAdmin(userId)) };
  };

  return (
    new Hono()
      .post("/api/spaces/:spaceId/delete", async (c) => {
        const me = await userID(c.req.raw.headers);
        if (!me) return c.json({ error: "未登录。" }, 401);
        const spaceId = c.req.param("spaceId");
        const { space, allowed } = await managed(spaceId, me);
        if (!space) return c.json({ error: "空间不存在。" }, 404);
        if (!allowed) return c.json({ error: "只有空间管理员和企业管理员可以删除空间。" }, 403);
        if (space.deletedAt) return c.json({ error: "空间已经删除了。" }, 409);
        const parsed = deleteBody.safeParse(await c.req.json().catch(() => null));
        if (!parsed.success || parsed.data.name.trim() !== space.name)
          return c.json({ error: "输入的空间名称不对。" }, 400);
        const result = await db.transaction((tx) => deleteSpace(tx, spaceId, me, clientIp(c.req.raw.headers)));
        if (!result) return c.json({ error: "空间已经删除了。" }, 409);
        return c.json({ purgeAt: result.purgeAt.toISOString() });
      })
      .post("/api/spaces/:spaceId/restore", async (c) => {
        const me = await userID(c.req.raw.headers);
        if (!me) return c.json({ error: "未登录。" }, 401);
        const spaceId = c.req.param("spaceId");
        const { space, allowed } = await managed(spaceId, me);
        if (!space) return c.json({ error: "空间不存在或已经彻底删除。" }, 404);
        if (!allowed) return c.json({ error: "只有空间管理员和企业管理员可以撤销删除。" }, 403);
        const result = await db.transaction((tx) => restoreSpace(tx, spaceId, me, clientIp(c.req.raw.headers)));
        if (!result) return c.json({ error: "空间没有被删除。" }, 409);
        return c.json({ ok: true });
      })
      // 提前彻底删除：只有企业管理员，只能删已经在回收站里的空间
      .post("/api/spaces/:spaceId/purge", async (c) => {
        const me = await userID(c.req.raw.headers);
        if (!me) return c.json({ error: "未登录。" }, 401);
        if (!(await isOrgAdmin(me))) return c.json({ error: "只有企业管理员可以彻底删除空间。" }, 403);
        const spaceId = c.req.param("spaceId");
        const result = await db.transaction((tx) => purgeSpace(tx, spaceId, me, clientIp(c.req.raw.headers)));
        if (!result) return c.json({ error: "回收站里没有这个空间。" }, 404);
        await Promise.all(result.files.map((key) => blobs.delete(key).catch(() => undefined)));
        return c.json({ ok: true });
      })
      .get("/api/space-trash", async (c) => {
        const me = await userID(c.req.raw.headers);
        if (!me) return c.json({ error: "未登录。" }, 401);
        if (!(await isOrgAdmin(me))) return c.json({ error: "只有企业管理员可以查看空间回收站。" }, 403);
        return c.json(await spaceTrash(db));
      })
  );
}
