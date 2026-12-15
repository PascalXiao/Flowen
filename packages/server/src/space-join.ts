import { randomUUID } from "node:crypto";
import { appendEvents, type Executor, schema, type Tx } from "@fp/db";
import { and, desc, eq, gt, inArray, ne } from "drizzle-orm";
import { writeAudit } from "./audit.ts";

/*
 * 申请加入空间：
 * - 不是成员的人打开空间的任何链接，看到申请页，填理由提交。
 * - 审批人在「空间设置 · 基本信息 · 空间访问设置」里设，新建空间时是创建人；没有审批人时不能自助申请，只能找管理员添加。
 * - 提交后审批人收到通知，在「空间设置 · 成员和权限」里同意或拒绝；空间管理员也能处理。
 * - 同意后申请人以「成员」角色加入；拒绝后可以重新申请。申请人收到结果通知。
 * - 再次提交会替换还没处理的那条。同一个人 1 分钟内只能提交一次。
 */

/** 同一个人两次提交之间至少隔这么久。 */
export const JOIN_REQUEST_COOLDOWN_MS = 60 * 1000;
export const JOIN_REASON_MAX = 500;

export class JoinError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429;
  constructor(status: 400 | 403 | 404 | 409 | 429, message: string) {
    super(message);
    this.status = status;
  }
}

async function userName(db: Executor, id: string) {
  const [user] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, id));
  return user?.name ?? "有人";
}

async function memberRole(db: Executor, spaceId: string, userId: string) {
  const [row] = await db
    .select({ role: schema.spaceMember.role })
    .from(schema.spaceMember)
    .where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, userId)));
  return row?.role ?? null;
}

/** 现在还有效的审批人：设置里的人，且仍是空间成员。 */
export async function activeApprovers(db: Executor, spaceId: string, approvers: string[]) {
  if (approvers.length === 0) return [];
  const rows = await db
    .select({ userId: schema.spaceMember.userId })
    .from(schema.spaceMember)
    .where(and(eq(schema.spaceMember.spaceId, spaceId), inArray(schema.spaceMember.userId, approvers)));
  const set = new Set(rows.map((r) => r.userId));
  return approvers.filter((id) => set.has(id));
}

async function liveSpace(db: Executor, spaceId: string) {
  const [space] = await db
    .select({
      id: schema.space.id,
      name: schema.space.name,
      deletedAt: schema.space.deletedAt,
      joinApprovers: schema.space.joinApprovers,
    })
    .from(schema.space)
    .where(eq(schema.space.id, spaceId));
  return space && !space.deletedAt ? space : null;
}

async function notifyUsers(
  tx: Tx,
  spaceId: string,
  actor: string,
  kind: "space" | "joinRequest",
  userIds: string[],
  text: string,
) {
  const targets = userIds.filter((id) => id !== actor);
  if (targets.length === 0) return;
  const [eventId] = await appendEvents(tx, [
    { spaceId, kind: kind === "joinRequest" ? "spaceJoinRequested" : "spaceJoinDecided", payload: {}, actor },
  ]);
  await tx
    .insert(schema.notification)
    .values(
      targets.map((userId) => ({
        id: `${eventId}:${userId}`,
        userId,
        spaceId,
        workItemId: null,
        kind,
        text,
        eventId: eventId as number,
      })),
    )
    .onConflictDoNothing();
}

export interface JoinStatus {
  space: { id: string; name: string };
  member: boolean;
  /** 空间有审批人，可以自助申请。 */
  canApply: boolean;
  /** 自己最近的一次申请（还没处理的，或者最近被拒绝的）。 */
  request: { id: string; status: "pending" | "rejected"; reason: string; createdAt: string } | null;
}

/** 申请人看到的状态。空间不存在或待删除时返回 null。 */
export async function joinStatus(db: Executor, spaceId: string, userId: string): Promise<JoinStatus | null> {
  const space = await liveSpace(db, spaceId);
  if (!space) return null;
  const member = (await memberRole(db, spaceId, userId)) != null;
  const [last] = await db
    .select()
    .from(schema.spaceJoinRequest)
    .where(
      and(
        eq(schema.spaceJoinRequest.spaceId, spaceId),
        eq(schema.spaceJoinRequest.userId, userId),
        ne(schema.spaceJoinRequest.status, "superseded"),
      ),
    )
    .orderBy(desc(schema.spaceJoinRequest.createdAt))
    .limit(1);
  const request =
    !member && last && (last.status === "pending" || last.status === "rejected")
      ? { id: last.id, status: last.status, reason: last.reason, createdAt: last.createdAt.toISOString() }
      : null;
  return {
    space: { id: space.id, name: space.name },
    member,
    canApply: (await activeApprovers(db, spaceId, space.joinApprovers)).length > 0,
    request,
  };
}

/** 提交申请。会替换自己还没处理的申请。 */
export async function requestJoin(tx: Tx, spaceId: string, userId: string, reasonInput: string, ip: string | null) {
  const reason = reasonInput.trim();
  if (!reason) throw new JoinError(400, "请填写申请理由。");
  if (reason.length > JOIN_REASON_MAX) throw new JoinError(400, `申请理由最多 ${JOIN_REASON_MAX} 个字。`);
  const space = await liveSpace(tx, spaceId);
  if (!space) throw new JoinError(404, "空间不存在。");
  if (await memberRole(tx, spaceId, userId)) throw new JoinError(409, "你已经是空间成员了。");
  const approvers = await activeApprovers(tx, spaceId, space.joinApprovers);
  if (approvers.length === 0) throw new JoinError(403, "这个空间没有设置审批人，请联系空间管理员添加你。");
  const recent = await tx.$count(
    schema.spaceJoinRequest,
    and(
      eq(schema.spaceJoinRequest.spaceId, spaceId),
      eq(schema.spaceJoinRequest.userId, userId),
      gt(schema.spaceJoinRequest.createdAt, new Date(Date.now() - JOIN_REQUEST_COOLDOWN_MS)),
    ),
  );
  if (recent > 0) throw new JoinError(429, "刚刚提交过，请稍等一分钟再试。");

  await tx
    .update(schema.spaceJoinRequest)
    .set({ status: "superseded" })
    .where(
      and(
        eq(schema.spaceJoinRequest.spaceId, spaceId),
        eq(schema.spaceJoinRequest.userId, userId),
        eq(schema.spaceJoinRequest.status, "pending"),
      ),
    );
  const id = randomUUID();
  await tx.insert(schema.spaceJoinRequest).values({ id, spaceId, userId, reason });
  const name = await userName(tx, userId);
  await notifyUsers(tx, spaceId, userId, "joinRequest", approvers, `${name} 申请加入空间「${space.name}」：${reason}`);
  await writeAudit(tx, {
    actor: userId,
    action: "space.joinRequest",
    spaceId,
    targetId: userId,
    targetName: name,
    detail: { reason },
    ip,
  });
  return { id };
}

/** 能处理这个空间的加入申请：审批人或空间管理员。 */
export async function canDecideJoin(db: Executor, spaceId: string, userId: string) {
  const space = await liveSpace(db, spaceId);
  if (!space) return false;
  const role = await memberRole(db, spaceId, userId);
  return role === "admin" || (role != null && space.joinApprovers.includes(userId));
}

export interface JoinRequestRow {
  id: string;
  userId: string;
  name: string;
  email: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
}

/** 待处理的申请，加上最近处理过的 20 条。 */
export async function joinRequests(db: Executor, spaceId: string): Promise<JoinRequestRow[]> {
  const decider = schema.user;
  const rows = await db
    .select({
      id: schema.spaceJoinRequest.id,
      userId: schema.spaceJoinRequest.userId,
      reason: schema.spaceJoinRequest.reason,
      status: schema.spaceJoinRequest.status,
      createdAt: schema.spaceJoinRequest.createdAt,
      decidedBy: schema.spaceJoinRequest.decidedBy,
      decidedAt: schema.spaceJoinRequest.decidedAt,
      name: schema.user.name,
      email: schema.user.email,
    })
    .from(schema.spaceJoinRequest)
    .innerJoin(schema.user, eq(schema.user.id, schema.spaceJoinRequest.userId))
    .where(and(eq(schema.spaceJoinRequest.spaceId, spaceId), ne(schema.spaceJoinRequest.status, "superseded")))
    .orderBy(desc(schema.spaceJoinRequest.createdAt))
    .limit(200);
  const deciderIds = [...new Set(rows.map((r) => r.decidedBy).filter((id): id is string => id != null))];
  const names = new Map(
    deciderIds.length === 0
      ? []
      : (
          await db.select({ id: decider.id, name: decider.name }).from(decider).where(inArray(decider.id, deciderIds))
        ).map((u) => [u.id, u.name]),
  );
  const members = new Set(
    (
      await db
        .select({ userId: schema.spaceMember.userId })
        .from(schema.spaceMember)
        .where(eq(schema.spaceMember.spaceId, spaceId))
    ).map((m) => m.userId),
  );
  const pending = rows.filter((r) => r.status === "pending" && !members.has(r.userId));
  const handled = rows.filter((r) => r.status === "approved" || r.status === "rejected").slice(0, 20);
  return [...pending, ...handled].map((r) => ({
    id: r.id,
    userId: r.userId,
    name: r.name,
    email: r.email,
    reason: r.reason,
    status: r.status as JoinRequestRow["status"],
    createdAt: r.createdAt.toISOString(),
    decidedBy: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
    decidedAt: r.decidedAt?.toISOString() ?? null,
  }));
}

/** 同意或拒绝。调用方已经判断过 canDecideJoin。 */
export async function decideJoin(
  tx: Tx,
  requestId: string,
  actor: string,
  approve: boolean,
  ip: string | null,
): Promise<{ spaceId: string }> {
  const [req] = await tx
    .update(schema.spaceJoinRequest)
    .set({ status: approve ? "approved" : "rejected", decidedBy: actor, decidedAt: new Date() })
    .where(and(eq(schema.spaceJoinRequest.id, requestId), eq(schema.spaceJoinRequest.status, "pending")))
    .returning();
  if (!req) throw new JoinError(409, "这条申请已经处理过了。");
  const space = await liveSpace(tx, req.spaceId);
  if (!space) throw new JoinError(404, "空间不存在。");
  const name = await userName(tx, req.userId);
  if (approve)
    await tx
      .insert(schema.spaceMember)
      .values({ spaceId: req.spaceId, userId: req.userId, role: "member" })
      .onConflictDoNothing();
  // 同一个人别的还没处理的申请（理论上没有）一起结束
  await tx
    .update(schema.spaceJoinRequest)
    .set({ status: "superseded" })
    .where(
      and(
        eq(schema.spaceJoinRequest.spaceId, req.spaceId),
        eq(schema.spaceJoinRequest.userId, req.userId),
        eq(schema.spaceJoinRequest.status, "pending"),
      ),
    );
  const who = await userName(tx, actor);
  await notifyUsers(
    tx,
    req.spaceId,
    actor,
    "space",
    [req.userId],
    approve
      ? `${who} 同意了你加入空间「${space.name}」的申请`
      : `${who} 拒绝了你加入空间「${space.name}」的申请，可以修改理由后重新申请`,
  );
  await writeAudit(tx, {
    actor,
    action: approve ? "space.joinApprove" : "space.joinReject",
    spaceId: req.spaceId,
    targetId: req.userId,
    targetName: name,
    detail: approve ? { role: "member" } : null,
    ip,
  });
  return { spaceId: req.spaceId };
}

/** 申请所在的空间（没有这条申请时为 null）。 */
export async function joinRequestSpace(db: Executor, requestId: string) {
  const [row] = await db
    .select({ spaceId: schema.spaceJoinRequest.spaceId })
    .from(schema.spaceJoinRequest)
    .where(eq(schema.spaceJoinRequest.id, requestId));
  return row?.spaceId ?? null;
}
