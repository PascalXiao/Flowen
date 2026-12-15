import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "@fp/db";
import { createTestDatabase } from "@fp/db/testing";
import { fetchFeishuOrg, runAutoOrgSync } from "@fp/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, createServices, type Services } from "../src/app.ts";

let services: Services;
let app: ReturnType<typeof createApp>;

/** 假的飞书开放平台：两层部门，部门直属的人分两页返回。 */
const feishuCalls: string[] = [];
async function fakeFeishu(url: string, init?: RequestInit): Promise<Response> {
  feishuCalls.push(url);
  const json = (data: unknown) =>
    new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  const u = new URL(url);
  if (u.pathname.endsWith("/tenant_access_token/internal")) {
    const body = JSON.parse(String(init?.body)) as { app_id: string };
    if (body.app_id !== "cli_test") return json({ code: 10003, msg: "invalid param" });
    return json({ code: 0, msg: "ok", tenant_access_token: "t-123", expire: 7200 });
  }
  if (new Headers(init?.headers).get("authorization") !== "Bearer t-123") return json({ code: 99991663, msg: "token" });
  if (u.pathname.endsWith("/departments/0/children"))
    return json({
      code: 0,
      data: {
        has_more: false,
        items: [
          {
            name: "研发中心",
            open_department_id: "od-rd",
            parent_department_id: "0",
            order: "1",
            leader_user_id: "ou-a",
          },
          { name: "前端组", open_department_id: "od-fe", parent_department_id: "od-rd", order: "1" },
          { name: "已撤销", open_department_id: "od-x", parent_department_id: "0", status: { is_deleted: true } },
        ],
      },
    });
  if (u.pathname.endsWith("/users/find_by_department")) {
    const dept = u.searchParams.get("department_id");
    if (dept === "od-rd" && !u.searchParams.get("page_token"))
      return json({
        code: 0,
        data: {
          has_more: true,
          page_token: "p2",
          items: [{ open_id: "ou-a", name: "Ada", enterprise_email: "Ada@Example.com", department_ids: ["od-rd"] }],
        },
      });
    if (dept === "od-rd")
      return json({
        code: 0,
        data: {
          has_more: false,
          items: [{ open_id: "ou-gone", name: "离职", email: "gone@example.com", status: { is_resigned: true } }],
        },
      });
    if (dept === "od-fe")
      return json({
        code: 0,
        data: {
          items: [
            { open_id: "ou-b", name: "Bob", email: "bob@example.com", department_ids: ["od-fe"] },
            { open_id: "ou-c", name: "Cleo", email: "cleo@example.com", department_ids: ["od-fe"] },
          ],
        },
      });
    return json({ code: 0, data: { items: [] } });
  }
  return json({ code: 404, msg: "not found" });
}

beforeAll(async () => {
  services = createServices(await createTestDatabase("fp_test_org_sync"), await mkdtemp(join(tmpdir(), "fp-files-")));
  services.feishu = { appId: "cli_test", appSecret: "secret", baseUrl: "https://open.feishu.example" };
  services.feishuFetch = fakeFeishu;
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

type Plan = {
  created: { name: string }[];
  renamed: { from: string; to: string }[];
  moved: { name: string }[];
  removed: { name: string }[];
  membersChanged: number;
  matched: number;
  unmatched: { name: string; email: string }[];
  unmatchedTotal: number;
  noEmail: number;
};

describe("org-structure sync", () => {
  let admin: User;
  let bob: User;
  let cleo: User;
  const db = new Proxy({} as Services["database"]["db"], { get: (_, key) => Reflect.get(services.database.db, key) });
  const orgTeams = async () => {
    const teams = await db.select().from(schema.team).where(eq(schema.team.source, "org"));
    const members = await db.select().from(schema.teamMember);
    return Object.fromEntries(
      teams.map((t) => [
        t.name,
        {
          ...t,
          parents: t.parentIds.map((p) => teams.find((x) => x.id === p)?.name),
          members: members.filter((m) => m.teamId === t.id).map((m) => m.userId),
        },
      ]),
    );
  };

  beforeAll(async () => {
    admin = await signUp("ada@example.com"); // 第一个注册的人是企业管理员
    bob = await signUp("bob@example.com");
    cleo = await signUp("cleo@example.com");
    // 一个手动团队和部门同名，同步来的要改个名字区分
    await db.insert(schema.team).values({ id: "manual-fe", name: "前端组", source: "manual", createdBy: admin.userId });
  });

  it("only org admins can use it", async () => {
    expect((await app.request("/api/org-sync", { headers: { cookie: bob.cookie } })).status).toBe(403);
    expect((await post("/api/org-sync/preview", bob, { source: "file", content: "x" })).status).toBe(403);
  });

  it("previews and imports a CSV file: path departments, members by email, unmatched people", async () => {
    const csv = [
      "﻿姓名,邮箱,部门",
      "Ada,ADA@example.com,研发中心",
      'Bob,bob@example.com,"研发中心/前端组;产品部"',
      "Dan,dan@example.com,研发中心/前端组",
      "Eve,,产品部",
    ].join("\r\n");
    const preview = await post("/api/org-sync/preview", admin, { source: "file", content: csv });
    expect(preview.status).toBe(200);
    const plan = (await preview.json()) as Plan;
    expect(plan.created.map((c) => c.name)).toEqual(["研发中心", "产品部", "前端组（研发中心）"]);
    expect(plan.matched).toBe(2);
    expect(plan.unmatched).toEqual([{ name: "Dan", email: "dan@example.com" }]);
    expect(plan.noEmail).toBe(1);
    expect(await orgTeams()).toEqual({}); // 预览不改

    const run = await post("/api/org-sync/run", admin, { source: "file", content: csv });
    expect(run.status).toBe(200);
    const teams = await orgTeams();
    expect(Object.keys(teams).sort()).toEqual(["产品部", "前端组（研发中心）", "研发中心"]);
    expect(teams["前端组（研发中心）"]?.parents).toEqual(["研发中心"]);
    expect(teams["前端组（研发中心）"]?.members).toEqual([bob.userId]);
    expect(teams.产品部?.members).toEqual([bob.userId]);
    expect(teams.研发中心?.members).toEqual([admin.userId]);

    const status = (await (await app.request("/api/org-sync", { headers: { cookie: admin.cookie } })).json()) as {
      feishuConfigured: boolean;
      syncedTeams: number;
      lastRun: { source: string; byName: string; result: { created: number; unmatchedTotal: number } };
    };
    expect(status.feishuConfigured).toBe(true);
    expect(status.syncedTeams).toBe(3);
    expect(status.lastRun.source).toBe("file");
    expect(status.lastRun.result.created).toBe(3);
    expect(status.lastRun.result.unmatchedTotal).toBe(1);
    const [log] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "org.sync"));
    expect(log?.actor).toBe(admin.userId);
  });

  it("re-importing the same file changes nothing; a changed file updates members and removes gone departments", async () => {
    const csv = "姓名,邮箱,部门\nAda,ada@example.com,研发中心\nBob,bob@example.com,研发中心/前端组;产品部";
    const same = (await (await post("/api/org-sync/preview", admin, { source: "file", content: csv })).json()) as Plan;
    expect([same.created, same.renamed, same.moved, same.removed, same.membersChanged]).toEqual([[], [], [], [], 0]);

    const changed = "姓名,邮箱,部门\nAda,ada@example.com,研发中心\nCleo,cleo@example.com,研发中心/前端组";
    const plan = (await (await post("/api/org-sync/run", admin, { source: "file", content: changed })).json()) as Plan;
    expect(plan.removed.map((r) => r.name)).toEqual(["产品部"]);
    const teams = await orgTeams();
    expect(Object.keys(teams).sort()).toEqual(["前端组（研发中心）", "研发中心"]);
    expect(teams["前端组（研发中心）"]?.members).toEqual([cleo.userId]);
    // 手动团队不动
    const [manual] = await db.select().from(schema.team).where(eq(schema.team.id, "manual-fe"));
    expect(manual?.name).toBe("前端组");
  });

  it("refuses a file without departments and keeps the teams", async () => {
    const res = await post("/api/org-sync/run", admin, { source: "file", content: '{"departments":[]}' });
    expect(res.status).toBe(400);
    expect(Object.keys(await orgTeams())).toHaveLength(2);
    const bad = await post("/api/org-sync/preview", admin, { source: "file", content: "a,b\n1,2" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("表头");
  });

  it("syncs from Feishu: departments by id, leader as admin, resigned users and deleted departments skipped", async () => {
    // 先把之前文件导入的团队停用成手动团队，免得和飞书的部门混在一起
    expect((await post("/api/org-sync/detach", admin)).status).toBe(200);
    expect(await orgTeams()).toEqual({});

    const res = await post("/api/org-sync/run", admin, { source: "feishu" });
    expect(res.status).toBe(200);
    const teams = await orgTeams();
    expect(Object.keys(teams).sort()).toEqual(["前端组（研发中心） 2", "研发中心 2"]);
    const rd = teams["研发中心 2"];
    const fe = teams["前端组（研发中心） 2"];
    expect(rd?.externalId).toBe("od-rd");
    expect(rd?.admins).toEqual([admin.userId]);
    expect(rd?.members).toEqual([admin.userId]);
    expect(fe?.parents).toEqual(["研发中心 2"]);
    expect(fe?.members.sort()).toEqual([bob.userId, cleo.userId].sort());
    expect(feishuCalls.some((u) => u.includes("page_token=p2"))).toBe(true);
  });

  it("reports Feishu errors and keeps the last result", async () => {
    const bad = createApp({
      ...services,
      feishu: { appId: "wrong", appSecret: "x", baseUrl: "https://open.feishu.example" },
    });
    const res = await bad.request("/api/org-sync/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ source: "feishu" }),
    });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("invalid param");
    const [row] = await db.select().from(schema.orgSync);
    expect((row?.lastResult as { error?: string }).error).toContain("invalid param");

    const none = createApp({ ...services, feishu: null });
    const off = await none.request("/api/org-sync/preview", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ source: "feishu" }),
    });
    expect(off.status).toBe(409);
  });

  it("auto sync runs once a day when switched on", async () => {
    const fetchSnapshot = () => fetchFeishuOrg(services.feishu as NonNullable<Services["feishu"]>, fakeFeishu);
    expect(await runAutoOrgSync(services.database, fetchSnapshot)).toBe(false); // 没开
    expect((await post("/api/org-sync/settings", admin, { autoSync: true })).status).toBe(200);
    await db.update(schema.orgSync).set({ lastRunAt: new Date(Date.now() - 24 * 3600 * 1000) });
    expect(await runAutoOrgSync(services.database, fetchSnapshot)).toBe(true);
    const [row] = await db.select().from(schema.orgSync);
    expect(row?.lastRunBy).toBeNull();
    expect(row?.lastSource).toBe("feishu");
    expect(await runAutoOrgSync(services.database, fetchSnapshot)).toBe(false); // 刚同步过
  });

  it("detach turns synced teams into manual teams with an admin", async () => {
    const res = await post("/api/org-sync/detach", admin);
    expect(((await res.json()) as { teams: number }).teams).toBe(2);
    const teams = await db.select().from(schema.team).where(eq(schema.team.externalId, "od-fe"));
    expect(teams[0]?.source).toBe("manual");
    expect(teams[0]?.admins).toEqual([admin.userId]);
    const [row] = await db.select().from(schema.orgSync);
    expect(row?.autoSync).toBe(false);
  });
});
