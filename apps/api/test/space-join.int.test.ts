import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "@fp/db";
import { createTestDatabase } from "@fp/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, createServices, type Services } from "../src/app.ts";

let services: Services;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  services = createServices(await createTestDatabase("fp_test_space_join"), await mkdtemp(join(tmpdir(), "fp-files-")));
  app = createApp(services);
});

afterAll(() => services?.database.close());

type User = { cookie: string; userId: string };

async function signUp(email: string): Promise<User> {
  const res = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:5173" },
    body: JSON.stringify({ email, password: "correct-horse-battery", name: email.split("@")[0] }),
  });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] as string;
  const body = (await res.json()) as { user: { id: string } };
  return { cookie, userId: body.user.id };
}

const post = (path: string, user: User, body: unknown = {}) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify(body),
  });
const get = (path: string, user: User) => app.request(path, { headers: { cookie: user.cookie } });

type Status = { member: boolean; canApply: boolean; request: { id: string; status: string; reason: string } | null };
type Row = { id: string; userId: string; status: string; reason: string; decidedBy: string | null };

describe("join-space requests", () => {
  const spaceId = randomUUID();
  let owner: User;
  let lead: User;
  let guest: User;
  let other: User;
  const db = new Proxy({} as Services["database"]["db"], { get: (_, key) => Reflect.get(services.database.db, key) });
  /** 让最近的申请看起来是一分钟以前提交的，绕开「一分钟一次」的限制。 */
  const age = () => db.update(schema.spaceJoinRequest).set({ createdAt: new Date(Date.now() - 120_000) });
  const notes = (user: User) =>
    db.select().from(schema.notification).where(eq(schema.notification.userId, user.userId));

  beforeAll(async () => {
    owner = await signUp("owner@example.com");
    lead = await signUp("lead@example.com");
    guest = await signUp("guest@example.com");
    other = await signUp("other@example.com");
    await services.zero.run("space.create", { id: spaceId, name: "交付空间" }, owner.userId);
    await db.insert(schema.spaceMember).values({ spaceId, userId: lead.userId, role: "member" });
  });

  it("makes the creator the approver, and only admins change approvers among members", async () => {
    const [space] = await db.select().from(schema.space).where(eq(schema.space.id, spaceId));
    expect(space?.joinApprovers).toEqual([owner.userId]);
    await expect(
      services.zero.run("space.setJoinApprovers", { spaceId, userIds: [lead.userId] }, lead.userId),
    ).rejects.toThrow("只有空间管理员");
    await expect(
      services.zero.run("space.setJoinApprovers", { spaceId, userIds: [guest.userId] }, owner.userId),
    ).rejects.toThrow("必须是空间成员");
  });

  it("lets a non-member see the space name and apply; approvers are notified", async () => {
    let res = await get(`/api/spaces/${spaceId}/join`, guest);
    expect(res.status).toBe(200);
    const status = (await res.json()) as Status & { space: { name: string } };
    expect(status).toMatchObject({ member: false, canApply: true, request: null, space: { name: "交付空间" } });

    expect((await post(`/api/spaces/${spaceId}/join`, guest, { reason: "  " })).status).toBe(400);
    res = await post(`/api/spaces/${spaceId}/join`, guest, { reason: "我负责测试" });
    expect(res.status).toBe(200);
    // 一分钟内不能再提交
    expect((await post(`/api/spaces/${spaceId}/join`, guest, { reason: "再说一次" })).status).toBe(429);
    // 已经是成员的不能申请
    expect((await post(`/api/spaces/${spaceId}/join`, lead, { reason: "x" })).status).toBe(409);
    // 空间不存在
    expect((await get(`/api/spaces/${randomUUID()}/join`, guest)).status).toBe(404);

    const ownerNotes = await notes(owner);
    expect(ownerNotes.map((n) => [n.kind, n.text])).toEqual([
      ["joinRequest", "guest 申请加入空间「交付空间」：我负责测试"],
    ]);
    expect(await notes(lead)).toEqual([]);
  });

  it("replaces a pending request when the applicant resubmits", async () => {
    await age();
    expect((await post(`/api/spaces/${spaceId}/join`, guest, { reason: "我负责测试和验收" })).status).toBe(200);
    const status = (await (await get(`/api/spaces/${spaceId}/join`, guest)).json()) as Status;
    expect(status.request).toMatchObject({ status: "pending", reason: "我负责测试和验收" });
    const rows = await db.select().from(schema.spaceJoinRequest);
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "superseded"]);
  });

  it("only approvers and space admins list and decide requests", async () => {
    expect((await get(`/api/spaces/${spaceId}/join-requests`, lead)).status).toBe(403);
    expect((await get(`/api/spaces/${spaceId}/join-requests`, guest)).status).toBe(403);
    const res = await get(`/api/spaces/${spaceId}/join-requests`, owner);
    const rows = (await res.json()) as Row[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: guest.userId, status: "pending", reason: "我负责测试和验收" });
    expect((await post(`/api/space-join-requests/${rows[0]?.id}/approve`, lead)).status).toBe(403);
    expect((await post(`/api/space-join-requests/${randomUUID()}/approve`, owner)).status).toBe(404);
  });

  it("rejecting lets the applicant apply again; approving adds them as a member", async () => {
    let rows = (await (await get(`/api/spaces/${spaceId}/join-requests`, owner)).json()) as Row[];
    expect((await post(`/api/space-join-requests/${rows[0]?.id}/reject`, owner)).status).toBe(200);
    expect((await post(`/api/space-join-requests/${rows[0]?.id}/approve`, owner)).status).toBe(409);
    let status = (await (await get(`/api/spaces/${spaceId}/join`, guest)).json()) as Status;
    expect(status).toMatchObject({ member: false, request: { status: "rejected" } });
    expect((await notes(guest)).map((n) => n.text)).toEqual([
      "owner 拒绝了你加入空间「交付空间」的申请，可以修改理由后重新申请",
    ]);

    // 设成负责人也能审批
    await services.zero.run("space.setJoinApprovers", { spaceId, userIds: [owner.userId, lead.userId] }, owner.userId);
    await age();
    expect((await post(`/api/spaces/${spaceId}/join`, guest, { reason: "补充：下周开始验收" })).status).toBe(200);
    rows = (await (await get(`/api/spaces/${spaceId}/join-requests`, lead)).json()) as Row[];
    const pending = rows.find((r) => r.status === "pending");
    expect((await post(`/api/space-join-requests/${pending?.id}/approve`, lead)).status).toBe(200);

    const [member] = await db
      .select()
      .from(schema.spaceMember)
      .where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, guest.userId)));
    expect(member?.role).toBe("member");
    status = (await (await get(`/api/spaces/${spaceId}/join`, guest)).json()) as Status;
    expect(status).toMatchObject({ member: true, request: null });
    rows = (await (await get(`/api/spaces/${spaceId}/join-requests`, owner)).json()) as Row[];
    expect(rows.map((r) => [r.status, r.decidedBy])).toEqual([
      ["approved", "lead"],
      ["rejected", "owner"],
    ]);
    const actions = await db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.spaceId, spaceId));
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining(["space.joinRequest", "space.joinReject", "space.joinApprove", "space.setJoinApprovers"]),
    );
  });

  it("without approvers nobody can self-apply", async () => {
    await services.zero.run("space.setJoinApprovers", { spaceId, userIds: [] }, owner.userId);
    const status = (await (await get(`/api/spaces/${spaceId}/join`, other)).json()) as Status;
    expect(status.canApply).toBe(false);
    expect((await post(`/api/spaces/${spaceId}/join`, other, { reason: "想看看" })).status).toBe(403);
  });

  it("hides deleted spaces", async () => {
    await services.zero.run("space.setJoinApprovers", { spaceId, userIds: [owner.userId] }, owner.userId);
    await db.update(schema.space).set({ deletedAt: new Date() }).where(eq(schema.space.id, spaceId));
    expect((await get(`/api/spaces/${spaceId}/join`, other)).status).toBe(404);
    expect((await post(`/api/spaces/${spaceId}/join`, other, { reason: "x" })).status).toBe(404);
  });
});
