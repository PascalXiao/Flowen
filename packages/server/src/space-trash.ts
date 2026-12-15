import { rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { appendEvents, type Database, type Executor, schema, type Tx } from "@fp/db";
import type { SpaceRole } from "@fp/db/schema";
import { SPACE_TRASH_DAYS, spacePurgeAt } from "@fp/sync";
import { and, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { writeAudit } from "./audit.ts";

/*
 * 删除空间和空间回收站：
 * - 删除：空间管理员或企业管理员，输入空间名确认。空间进入「待彻底删除」，
 *   空间列表、切换、搜索、工作台、新建都不再出现；只有空间管理员还能进去（撤销或者再看一眼）。
 *   自动化和 Webhook 照常运行。所有空间管理员收到通知。
 * - 撤销删除：30 天内，空间管理员或企业管理员。
 * - 彻底删除：到期后后台每小时清一次；企业管理员也可以在空间回收站里提前清。
 *   空间的配置、工作项、动态流水和附件文件全部删掉，不能恢复；审计日志保留。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 彻底删除的时间。 */
export const purgeAt = (deletedAt: Date) => new Date(spacePurgeAt(deletedAt.getTime()));

/** 用户在空间里的角色；不是成员，或者空间待删除而他不是管理员时返回 null。 */
export async function spaceAccess(db: Executor, spaceId: string, userId: string): Promise<SpaceRole | null> {
  const [row] = await db
    .select({ role: schema.spaceMember.role, deletedAt: schema.space.deletedAt })
    .from(schema.spaceMember)
    .innerJoin(schema.space, eq(schema.space.id, schema.spaceMember.spaceId))
    .where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, userId)));
  if (!row) return null;
  return row.deletedAt && row.role !== "admin" ? null : row.role;
}

/** 给空间管理员发一条空间级的通知（操作者自己不收）。 */
async function notifyAdmins(tx: Tx, spaceId: string, actor: string, kind: string, text: string) {
  const [eventId] = await appendEvents(tx, [{ spaceId, kind, payload: {}, actor }]);
  const admins = await tx
    .select({ userId: schema.spaceMember.userId })
    .from(schema.spaceMember)
    .where(
      and(
        eq(schema.spaceMember.spaceId, spaceId),
        eq(schema.spaceMember.role, "admin"),
        ne(schema.spaceMember.userId, actor),
      ),
    );
  if (admins.length === 0) return;
  await tx
    .insert(schema.notification)
    .values(
      admins.map((a) => ({
        id: `${eventId}:${a.userId}`,
        userId: a.userId,
        spaceId,
        workItemId: null,
        kind: "space" as const,
        text,
        eventId: eventId as number,
      })),
    )
    .onConflictDoNothing();
}

async function actorName(tx: Tx, actor: string) {
  const [user] = await tx.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, actor));
  return user?.name ?? "有人";
}

/** 删除空间（进回收站）。调用方已经判断过权限和确认的名字。 */
export async function deleteSpace(tx: Tx, spaceId: string, actor: string, ip: string | null) {
  const [space] = await tx
    .update(schema.space)
    .set({ deletedAt: new Date(), deletedBy: actor })
    .where(and(eq(schema.space.id, spaceId), sql`${schema.space.deletedAt} is null`))
    .returning({ name: schema.space.name, deletedAt: schema.space.deletedAt });
  if (!space?.deletedAt) return null;
  const who = await actorName(tx, actor);
  const date = purgeAt(space.deletedAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
  await notifyAdmins(
    tx,
    spaceId,
    actor,
    "spaceDeleted",
    `${who} 删除了空间「${space.name}」，${date} 前可以撤销，之后彻底删除`,
  );
  await writeAudit(tx, { actor, action: "space.delete", spaceId, targetId: spaceId, targetName: space.name, ip });
  return { name: space.name, purgeAt: purgeAt(space.deletedAt) };
}

/** 撤销删除。 */
export async function restoreSpace(tx: Tx, spaceId: string, actor: string, ip: string | null) {
  const [space] = await tx
    .update(schema.space)
    .set({ deletedAt: null, deletedBy: null })
    .where(and(eq(schema.space.id, spaceId), isNotNull(schema.space.deletedAt)))
    .returning({ name: schema.space.name });
  if (!space) return null;
  const who = await actorName(tx, actor);
  await notifyAdmins(tx, spaceId, actor, "spaceRestored", `${who} 撤销了空间「${space.name}」的删除`);
  await writeAudit(tx, { actor, action: "space.restore", spaceId, targetId: spaceId, targetName: space.name, ip });
  return { name: space.name };
}

/**
 * 彻底删除一个待删除的空间，返回要删掉的附件文件的存储键（文件在事务提交后由调用方删）。
 * 没有级联的外键要按依赖顺序先删；别的空间指向这个空间的跨空间关联和层级也一起删掉。
 */
export async function purgeSpace(tx: Tx, spaceId: string, actor: string | null, ip: string | null) {
  const [space] = await tx
    .select({ name: schema.space.name, deletedAt: schema.space.deletedAt })
    .from(schema.space)
    .where(eq(schema.space.id, spaceId));
  if (!space?.deletedAt) return null;

  const types = sql`(select id from work_item_type where space_id = ${spaceId})`;
  const items = sql`(select id from work_item where space_id = ${spaceId})`;
  const events = sql`(select id from event_log where space_id = ${spaceId})`;
  const rules = sql`(select id from automation_rule where space_id = ${spaceId})`;
  const defs = sql`(select id from relation_def where space_id = ${spaceId} or to_space_id = ${spaceId}
    or from_type_id in ${types} or to_type_id in ${types})`;

  const files = await tx
    .select({ key: schema.attachment.storageKey })
    .from(schema.attachment)
    .where(sql`${schema.attachment.workItemId} in ${items}`);

  // 事件和规则的执行、推送、外部请求记录
  await tx.execute(sql`delete from automation_request where event_id in ${events} or rule_id in ${rules}`);
  await tx.execute(sql`delete from automation_run where event_id in ${events} or rule_id in ${rules}`);
  await tx.execute(sql`delete from webhook_delivery where event_id in ${events}`);
  await tx.execute(sql`delete from infra.outbox where event_id in ${events}`);
  // 碰到这个空间的关联（包括别的空间建的跨空间关联）和以它的类型为根的层级
  await tx.execute(sql`delete from relation where relation_def_id in ${defs}`);
  await tx.execute(sql`delete from relation_def where id in ${defs}`);
  await tx.execute(sql`delete from hierarchy where space_id = ${spaceId} or root_type_id in ${types}`);
  // 工作项（字段值、节点、评论、附件记录等随之级联删除）和动态流水
  await tx.execute(sql`delete from work_item where space_id = ${spaceId}`);
  await tx.execute(sql`delete from event_log where space_id = ${spaceId}`);
  await tx.execute(sql`delete from automation_rule where space_id = ${spaceId}`);
  await tx.execute(sql`delete from webhook where space_id = ${spaceId}`);
  // 类型和它的字段、角色、流程
  await tx.execute(
    sql`delete from flow_version where template_id in (select id from flow_template where type_id in ${types})`,
  );
  await tx.execute(sql`delete from flow_template where type_id in ${types}`);
  await tx.execute(sql`delete from field_def where type_id in ${types}`);
  await tx.execute(sql`delete from role_def where type_id in ${types}`);
  await tx.execute(sql`delete from work_item_type where space_id = ${spaceId}`);
  await tx.execute(sql`delete from business_line where space_id = ${spaceId}`);
  // 成员、视图、图表、用户组、通知等随空间级联删除
  await tx.delete(schema.space).where(eq(schema.space.id, spaceId));

  await writeAudit(tx, {
    actor,
    action: "space.purge",
    spaceId: null,
    targetId: spaceId,
    targetName: space.name,
    detail: actor ? null : { auto: true },
    ip,
  });
  return { name: space.name, files: files.map((f) => f.key) };
}

/** 删掉附件文件。文件已经不在时忽略。 */
export async function removeFiles(root: string, keys: readonly string[]) {
  const base = resolve(root);
  for (const key of keys) {
    const path = resolve(base, key);
    if (!path.startsWith(base + sep)) continue;
    await rm(path, { force: true });
  }
}

/**
 * 彻底删除到期的空间（删除超过 30 天）。每个空间一个事务，可以安全重试。
 * filesDir 为空时（这个进程看不到附件目录）只删数据库里的记录。
 */
export async function purgeExpiredSpaces(database: Database, filesDir: string | null, now = Date.now()) {
  const expired = await database.db
    .select({ id: schema.space.id })
    .from(schema.space)
    .where(lt(schema.space.deletedAt, new Date(now - SPACE_TRASH_DAYS * DAY_MS)));
  let purged = 0;
  for (const { id } of expired) {
    const result = await database.db.transaction((tx) => purgeSpace(tx, id, null, null));
    if (!result) continue;
    purged++;
    if (filesDir) await removeFiles(filesDir, result.files);
  }
  return purged;
}

/** 空间回收站（企业管理员）：待彻底删除的空间，和保留期内彻底删除过的空间（来自审计日志）。 */
export async function spaceTrash(db: Executor) {
  const pending = await db
    .select({
      id: schema.space.id,
      name: schema.space.name,
      deletedAt: schema.space.deletedAt,
      deletedByName: schema.user.name,
    })
    .from(schema.space)
    .leftJoin(schema.user, eq(schema.user.id, schema.space.deletedBy))
    .where(isNotNull(schema.space.deletedAt))
    .orderBy(schema.space.deletedAt);
  const admins = pending.length
    ? await db
        .select({ spaceId: schema.spaceMember.spaceId, name: schema.user.name })
        .from(schema.spaceMember)
        .innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId))
        .where(
          and(
            eq(schema.spaceMember.role, "admin"),
            inArray(
              schema.spaceMember.spaceId,
              pending.map((p) => p.id),
            ),
          ),
        )
    : [];
  const purged = await db
    .select({
      id: schema.auditLog.targetId,
      name: schema.auditLog.targetName,
      at: schema.auditLog.at,
      actorName: schema.user.name,
    })
    .from(schema.auditLog)
    .leftJoin(schema.user, eq(schema.user.id, schema.auditLog.actor))
    .where(eq(schema.auditLog.action, "space.purge"))
    .orderBy(sql`${schema.auditLog.id} desc`)
    .limit(200);
  return {
    pending: pending.map((p) => ({
      id: p.id,
      name: p.name,
      deletedAt: (p.deletedAt as Date).toISOString(),
      purgeAt: purgeAt(p.deletedAt as Date).toISOString(),
      deletedByName: p.deletedByName,
      admins: admins.filter((a) => a.spaceId === p.id).map((a) => a.name),
    })),
    purged: purged.map((p) => ({ id: p.id, name: p.name, at: p.at.toISOString(), actorName: p.actorName })),
  };
}

export type SpaceTrash = Awaited<ReturnType<typeof spaceTrash>>;
