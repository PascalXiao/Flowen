import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "@fp/db";
import { createTestDatabase } from "@fp/db/testing";
import { demoSample } from "@fp/engine";
import { purgeExpiredSpaces } from "@fp/server";
import type { AuditEntry } from "@fp/sync";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, createServices, type Services } from "../src/app.ts";
import { importDemoTemplate } from "../src/seed/demo.ts";

let services: Services;
let app: ReturnType<typeof createApp>;
let filesDir: string;

beforeAll(async () => {
  filesDir = await mkdtemp(join(tmpdir(), "fp-files-"));
  services = createServices(await createTestDatabase("fp_test_space_admin"), filesDir);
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

const post = (path: string, user: User, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie },
    body: JSON.stringify(body),
  });

const audit = async (user: User, query = "") => {
  const res = await app.request(`/api/audit${query}`, { headers: { cookie: user.cookie } });
  return { status: res.status, body: (await res.json()) as { entries: AuditEntry[]; next: number | null } };
};

describe("org admins, space templates, copy space and the audit log", () => {
  const source = randomUUID();
  let boss: User;
  let pm: User;
  let dev: User;
  let typeId: string;
  let itemId: string;
  let templateId: string;

  beforeAll(async () => {
    boss = await signUp("boss@example.com");
    pm = await signUp("pm@example.com");
    dev = await signUp("dev@example.com");
    await services.zero.run("space.create", { id: source, name: "源空间" }, pm.userId);
    await services.database.db.insert(schema.spaceMember).values({ spaceId: source, userId: dev.userId });
    ({ typeId } = await importDemoTemplate(services.database.db, source));
    const { F } = demoSample;
    itemId = randomUUID();
    await services.zero.run(
      "workItem.create",
      {
        id: itemId,
        typeId,
        name: "示例项目",
        fields: {
          [F.needMigration]: "是",
          [F.needCampaign]: "是",
          [F.needInterview]: "否",
          [F.needVideo]: "是",
          [F.needCompliance]: "是",
        },
        roles: { 产品经理: [pm.userId], 技术负责人: [dev.userId] },
      },
      pm.userId,
    );
    const groupId = randomUUID();
    await services.zero.run("userGroup.create", { id: groupId, spaceId: source, name: "研发组" }, pm.userId);
    await services.zero.run("userGroup.setMembers", { id: groupId, userIds: [dev.userId] }, pm.userId);
    await services.zero.run(
      "workItemType.setPermissions",
      { typeId, permissions: { view: { members: "involved", [`group:${groupId}`]: "all" } } },
      pm.userId,
    );
    await services.zero.run(
      "view.create",
      { id: randomUUID(), spaceId: source, name: "我的项目", filter: { typeIds: [typeId] } },
      pm.userId,
    );
  });

  it("makes the first person to sign up an org admin", async () => {
    const admins = await services.database.db.select().from(schema.orgAdmin);
    expect(admins.map((a) => a.userId)).toEqual([boss.userId]);
    await expect(services.zero.run("org.setAdmin", { userId: pm.userId, admin: true }, pm.userId)).rejects.toThrow(
      "只有企业管理员",
    );
    await expect(services.zero.run("org.setAdmin", { userId: boss.userId, admin: false }, boss.userId)).rejects.toThrow(
      "至少要有一个",
    );
  });

  it("saves a space as a template; only org admins may publish org templates", async () => {
    const includes = { views: true, charts: false, items: true };
    let res = await post("/api/space-templates", dev, { spaceId: source, name: "x", includes });
    expect(res.status).toBe(403);
    res = await post("/api/space-templates", pm, { spaceId: source, name: "x", scope: "org", includes });
    expect(res.status).toBe(403);
    res = await post("/api/space-templates", pm, { spaceId: source, name: "新品模板", includes });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      id: string;
      summary: { types: { name: string }[]; items: number; views: string[] };
    };
    templateId = body.id;
    expect(body.summary).toMatchObject({ types: [{ name: "项目" }], items: 1, views: ["我的项目"] });
  });

  it("creates a space from a personal template only for its creator", async () => {
    const denied = await post("/api/spaces/from-template", dev, { templateId, name: "偷用" });
    expect(denied.status).toBe(404);
    const res = await post("/api/spaces/from-template", pm, { templateId, name: "新品二期" });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const { db } = services.database;
    const types = await db.select().from(schema.workItemType).where(eq(schema.workItemType.spaceId, id));
    expect(types.map((t) => [t.name, t.id])).toEqual([["项目", `${id}/project`]]);
    // 权限里的用户组跟着换了 id，组是空的
    const [group] = await db.select().from(schema.userGroup).where(eq(schema.userGroup.spaceId, id));
    expect(types[0]?.permissions?.view).toEqual({ members: "involved", [`group:${group?.id}`]: "all" });
    // 工作项带过来了，不是新空间成员的人从角色里去掉
    const items = await db.select().from(schema.workItem).where(eq(schema.workItem.spaceId, id));
    expect(items).toHaveLength(1);
    expect(items[0]?.id).not.toBe(itemId);
    expect(items[0]?.flowVersionId?.startsWith(id)).toBe(true);
    const roles = await db
      .select()
      .from(schema.roleMember)
      .where(eq(schema.roleMember.workItemId, items[0]?.id ?? ""));
    expect([...new Set(roles.map((r) => r.userId))]).toEqual([pm.userId]);
    const nodes = await db
      .select()
      .from(schema.nodeInstance)
      .where(eq(schema.nodeInstance.workItemId, items[0]?.id ?? ""));
    expect(nodes).toHaveLength(33);
    expect(nodes.flatMap((n) => n.owners)).not.toContain(dev.userId);
    const members = await db.select().from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, id));
    expect(members.map((m) => [m.userId, m.role])).toEqual([[pm.userId, "admin"]]);
    // 源空间原样不动
    const original = await db.select().from(schema.roleMember).where(eq(schema.roleMember.workItemId, itemId));
    expect([...new Set(original.map((r) => r.userId))].sort()).toEqual([pm.userId, dev.userId].sort());
  });

  it("copies a space's configuration, optionally with its members", async () => {
    const res = await post(`/api/spaces/${source}/copy`, pm, { name: "源空间 副本", members: true });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const { db } = services.database;
    expect(await db.$count(schema.workItem, eq(schema.workItem.spaceId, id))).toBe(0);
    const members = await db.select().from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, id));
    expect(members.map((m) => [m.userId, m.role]).sort()).toEqual(
      [
        [pm.userId, "admin"],
        [dev.userId, "member"],
      ].sort(),
    );
    const [group] = await db.select().from(schema.userGroup).where(eq(schema.userGroup.spaceId, id));
    const groupMembers = await db
      .select()
      .from(schema.userGroupMember)
      .where(eq(schema.userGroupMember.groupId, group?.id ?? ""));
    expect(groupMembers.map((m) => m.userId)).toEqual([dev.userId]);
    const access = await db
      .select()
      .from(schema.typeAccess)
      .where(eq(schema.typeAccess.typeId, `${id}/project`));
    expect(access).toEqual([{ typeId: `${id}/project`, userId: dev.userId, level: "all" }]);
    const views = await db.select().from(schema.savedView).where(eq(schema.savedView.spaceId, id));
    expect(views.map((v) => v.filter)).toEqual([{ typeIds: [`${id}/project`] }]);

    const denied = await post(`/api/spaces/${source}/copy`, dev, { name: "x" });
    expect(denied.status).toBe(403);
  });

  it("publishes an org template, which everyone can then use", async () => {
    await services.zero.run(
      "spaceTemplate.update",
      { id: templateId, name: "新品模板", description: "标准流程", scope: "org" },
      boss.userId,
    );
    const res = await post("/api/spaces/from-template", dev, { templateId, name: "开发的空间" });
    expect(res.status).toBe(201);
    await expect(services.zero.run("spaceTemplate.delete", { id: templateId }, dev.userId)).rejects.toThrow(
      "只有模板的创建人",
    );
  });

  it("records config, member and space operations in the audit log", async () => {
    const forbidden = await audit(dev);
    expect(forbidden.status).toBe(403);
    // 空间管理员只能看自己空间的
    const mine = await audit(pm, `?spaceId=${source}`);
    expect(mine.status).toBe(200);
    expect(mine.body.entries.map((e) => e.action).reverse()).toEqual([
      "space.create",
      "userGroup.create",
      "userGroup.setMembers",
      "workItemType.setPermissions",
      "view.create",
      "spaceTemplate.create",
    ]);
    const group = mine.body.entries.find((e) => e.action === "userGroup.setMembers");
    expect(group).toMatchObject({ actorName: "pm", spaceName: "源空间", targetName: "研发组", category: "member" });

    const all = await audit(boss, "?category=space");
    expect(all.body.entries.map((e) => e.action)).toEqual([
      "space.createFromTemplate",
      "space.copy",
      "space.createFromTemplate",
      "space.create",
    ]);
    const logins = await audit(boss, `?actor=${dev.userId}&category=account`);
    expect(logins.body.entries.map((e) => e.action)).toEqual(["account.login", "account.signUp"]);
    const page = await audit(boss, "?limit=2");
    expect(page.body.entries).toHaveLength(2);
    expect(page.body.next).toBe(page.body.entries[1]?.id);
    const search = await audit(boss, `?q=${encodeURIComponent("复制空间")}`);
    expect(search.body.entries.map((e) => e.action)).toEqual(["space.copy"]);
  });
});

describe("teams", () => {
  let admin: User;
  let lead: User;
  let member: User;
  const rd = randomUUID();
  const fe = randomUUID();

  beforeAll(async () => {
    [admin] = await services.database.db
      .select({ userId: schema.orgAdmin.userId })
      .from(schema.orgAdmin)
      .then((rows) => rows.map((r) => ({ userId: r.userId, cookie: "" })));
    lead = await signUp("lead@example.com");
    member = await signUp("member@example.com");
  });

  it("lets anyone create a team and become its admin; parents must not form a cycle", async () => {
    await services.zero.run("team.create", { id: rd, name: "研发", members: [lead.userId] }, lead.userId);
    await services.zero.run(
      "team.create",
      { id: fe, name: "前端", parentIds: [rd], members: [member.userId] },
      lead.userId,
    );
    const [team] = await services.database.db.select().from(schema.team).where(eq(schema.team.id, rd));
    expect(team).toMatchObject({ admins: [lead.userId], parentIds: [], spaceIds: null });
    await expect(
      services.zero.run("team.update", { id: rd, name: "研发", parentIds: [fe], admins: [lead.userId] }, lead.userId),
    ).rejects.toThrow("成环");
    await expect(
      services.zero.run("team.setMembers", { id: rd, userIds: [member.userId] }, member.userId),
    ).rejects.toThrow("只有团队管理员");
  });

  it("org admins manage any team; deleting a team detaches its children", async () => {
    await services.zero.run("team.setMembers", { id: rd, userIds: [lead.userId, member.userId] }, admin?.userId ?? "");
    await services.zero.run("team.delete", { id: rd }, admin?.userId ?? "");
    const [child] = await services.database.db.select().from(schema.team).where(eq(schema.team.id, fe));
    expect(child?.parentIds).toEqual([]);
    const rows = await services.database.db
      .select()
      .from(schema.teamMember)
      .where(and(eq(schema.teamMember.teamId, rd)));
    expect(rows).toEqual([]);
  });
});

describe("space home page", () => {
  const source = randomUUID();
  let pm: User;
  let dev: User;

  beforeAll(async () => {
    pm = await signUp(`home-pm-${source}@example.com`);
    dev = await signUp(`home-dev-${source}@example.com`);
    await services.zero.run("space.create", { id: source, name: "主页" }, pm.userId);
    await services.database.db.insert(schema.spaceMember).values({ spaceId: source, userId: dev.userId });
  });

  it("saves the space home page for everyone; a copy keeps the cards whose view or chart came along", async () => {
    const run = (name: string, args: unknown, user: User) => services.zero.run(name, args, user.userId);
    const publicView = randomUUID();
    const personalView = randomUUID();
    const chart = randomUUID();
    await run("view.create", { id: publicView, spaceId: source, name: "首页视图", filter: {} }, pm);
    await run(
      "view.create",
      { id: personalView, spaceId: source, name: "我的草稿", filter: {}, visibility: "personal" },
      pm,
    );
    await run(
      "chart.create",
      { id: chart, spaceId: source, name: "数量", filter: {}, config: { kind: "indicator", metric: { agg: "count" } } },
      pm,
    );
    const description = {
      id: "d",
      kind: "description",
      title: "",
      text: "新品项目都在这里",
      showAdmins: true,
      wide: true,
    };
    const cards = [
      description,
      { id: "v", kind: "view", viewId: publicView, wide: true },
      { id: "s", kind: "schedule", wide: false },
      { id: "c", kind: "chart", chartId: chart, wide: false },
    ];
    await expect(run("space.setHome", { spaceId: source, cards }, dev)).rejects.toThrow("只有空间管理员");
    await expect(
      run(
        "space.setHome",
        { spaceId: source, cards: [{ id: "v", kind: "view", viewId: personalView, wide: true }] },
        pm,
      ),
    ).rejects.toThrow("个人视图");
    await expect(
      run("space.setHome", { spaceId: source, cards: [{ id: "c", kind: "chart", chartId: "nope", wide: true }] }, pm),
    ).rejects.toThrow("图表不存在");
    await expect(run("space.setHome", { spaceId: source, cards: [description, description] }, pm)).rejects.toThrow(
      "重复",
    );
    await run("space.setHome", { spaceId: source, cards }, pm);
    const { db } = services.database;
    const [saved] = await db.select().from(schema.space).where(eq(schema.space.id, source));
    expect(saved?.home).toEqual({ cards });

    // 复制空间不带图表：图表卡片去掉，视图卡片指向副本里的视图
    const res = await post(`/api/spaces/${source}/copy`, pm, { name: "主页副本", charts: false });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const [copy] = await db.select().from(schema.space).where(eq(schema.space.id, id));
    const views = await db.select().from(schema.savedView).where(eq(schema.savedView.spaceId, id));
    const copiedView = views.find((v) => v.name === "首页视图");
    expect(copiedView?.id).not.toBe(publicView);
    expect(copy?.home).toEqual({
      cards: [description, { id: "v", kind: "view", viewId: copiedView?.id, wide: true }, cards[2]],
    });
  });
});

describe("deleting a space and the space recycle bin", () => {
  const spaceA = randomUUID();
  const spaceB = randomUUID();
  const spaceC = randomUUID();
  let orgAdmin: User;
  let pm: User;
  let pm2: User;
  let dev: User;
  let typeA: string;
  let itemA: string;
  let itemB: string;
  let crossDef: string;
  const storageKey = `trash/${randomUUID()}`;
  const DAY = 24 * 60 * 60 * 1000;

  const get = (path: string, user: User) => app.request(path, { headers: { cookie: user.cookie } });
  const run = (name: string, args: unknown, user: User) => services.zero.run(name, args, user.userId);
  const spaceRow = async (id: string) =>
    (await services.database.db.select().from(schema.space).where(eq(schema.space.id, id)))[0];

  beforeAll(async () => {
    const tag = randomUUID();
    orgAdmin = await signUp(`trash-boss-${tag}@example.com`);
    pm = await signUp(`trash-pm-${tag}@example.com`);
    pm2 = await signUp(`trash-pm2-${tag}@example.com`);
    dev = await signUp(`trash-dev-${tag}@example.com`);
    const { db } = services.database;
    await db.insert(schema.orgAdmin).values({ userId: orgAdmin.userId });
    for (const [id, name] of [
      [spaceA, "待删空间"],
      [spaceB, "邻居空间"],
      [spaceC, "另一个空间"],
    ] as const)
      await run("space.create", { id, name }, pm);
    await db.insert(schema.spaceMember).values([
      { spaceId: spaceA, userId: dev.userId },
      { spaceId: spaceA, userId: pm2.userId, role: "admin" },
    ]);
    ({ typeId: typeA } = await importDemoTemplate(db, spaceA));
    const { typeId: typeB } = await importDemoTemplate(db, spaceB);
    const { F } = demoSample;
    const fields = {
      [F.needMigration]: "否",
      [F.needCampaign]: "否",
      [F.needInterview]: "否",
      [F.needVideo]: "否",
      [F.needCompliance]: "否",
    };
    itemA = randomUUID();
    itemB = randomUUID();
    await run("workItem.create", { id: itemA, typeId: typeA, name: "A 里的项目", fields, roles: {} }, pm);
    await run("workItem.create", { id: itemB, typeId: typeB, name: "B 里的项目", fields, roles: {} }, pm);
    // 附件：数据库记录加文件
    await services.blobs.put(storageKey, new Blob(["hello"]).stream());
    await db.insert(schema.attachment).values({
      id: randomUUID(),
      workItemId: itemA,
      name: "a.txt",
      contentType: "text/plain",
      size: 5,
      storageKey,
      uploadedBy: pm.userId,
    });
    // B 建的跨空间关联指向 A 的类型，B 的工作项关联了 A 的工作项
    crossDef = randomUUID();
    await run(
      "relationDef.create",
      { id: crossDef, fromTypeId: typeB, toTypeId: typeA, name: "依赖", cardinality: "many" },
      pm,
    );
    await run("relation.add", { id: randomUUID(), relationDefId: crossDef, fromId: itemB, toId: itemA }, pm);
  });

  it("only space admins and org admins delete, after typing the space name; space admins are notified", async () => {
    let res = await post(`/api/spaces/${spaceA}/delete`, dev, { name: "待删空间" });
    expect(res.status).toBe(403);
    res = await post(`/api/spaces/${spaceA}/delete`, pm, { name: "待删" });
    expect(res.status).toBe(400);
    res = await post(`/api/spaces/${spaceA}/delete`, pm, { name: "待删空间" });
    expect(res.status).toBe(200);
    const { purgeAt } = (await res.json()) as { purgeAt: string };
    expect(Date.parse(purgeAt) - Date.now()).toBeGreaterThan(29 * DAY);
    expect((await spaceRow(spaceA))?.deletedBy).toBe(pm.userId);
    res = await post(`/api/spaces/${spaceA}/delete`, pm, { name: "待删空间" });
    expect(res.status).toBe(409);

    const { db } = services.database;
    const notes = await db.select().from(schema.notification).where(eq(schema.notification.spaceId, spaceA));
    expect(notes.map((n) => [n.userId, n.kind])).toEqual([[pm2.userId, "space"]]);
    expect(notes[0]?.text).toContain("删除了空间「待删空间」");
    const log = await audit(pm, `?spaceId=${spaceA}`);
    expect(log.body.entries[0]).toMatchObject({ action: "space.delete", targetName: "待删空间" });
  });

  it("leaves a deleted space only to its admins", async () => {
    expect((await get(`/api/spaces/${spaceA}/dashboard`, dev)).status).toBe(404);
    expect((await get(`/api/spaces/${spaceA}/dashboard`, pm)).status).toBe(200);
    await expect(
      run("view.create", { id: randomUUID(), spaceId: spaceA, name: "x", filter: {} }, dev),
    ).rejects.toThrow();
    // 别的空间照常
    expect((await get(`/api/spaces/${spaceB}/dashboard`, pm)).status).toBe(200);
  });

  it("lets space admins and org admins undo the delete", async () => {
    let res = await post(`/api/spaces/${spaceA}/restore`, dev, {});
    expect(res.status).toBe(403);
    res = await post(`/api/spaces/${spaceA}/restore`, pm2, {});
    expect(res.status).toBe(200);
    expect((await spaceRow(spaceA))?.deletedAt).toBeNull();
    expect((await get(`/api/spaces/${spaceA}/dashboard`, dev)).status).toBe(200);
    res = await post(`/api/spaces/${spaceA}/restore`, pm2, {});
    expect(res.status).toBe(409);
    // 企业管理员不是空间成员也能删和撤销
    res = await post(`/api/spaces/${spaceC}/delete`, orgAdmin, { name: "另一个空间" });
    expect(res.status).toBe(200);
    res = await post(`/api/spaces/${spaceA}/delete`, pm, { name: "待删空间" });
    expect(res.status).toBe(200);
  });

  it("shows the recycle bin to org admins, who may purge early", async () => {
    expect((await get("/api/space-trash", pm)).status).toBe(403);
    expect((await post(`/api/spaces/${spaceC}/purge`, pm, {})).status).toBe(403);
    let res = await get("/api/space-trash", orgAdmin);
    expect(res.status).toBe(200);
    const trash = (await res.json()) as {
      pending: { id: string; name: string; admins: string[]; deletedByName: string }[];
    };
    const a = trash.pending.find((p) => p.id === spaceA);
    expect(a?.admins).toHaveLength(2);
    expect(a?.deletedByName).toMatch(/^trash-pm-/);
    expect(trash.pending.some((p) => p.id === spaceC)).toBe(true);
    expect((await post(`/api/spaces/${spaceB}/purge`, orgAdmin, {})).status).toBe(404);
    res = await post(`/api/spaces/${spaceC}/purge`, orgAdmin, {});
    expect(res.status).toBe(200);
    expect(await spaceRow(spaceC)).toBeUndefined();
  });

  it("purges spaces 30 days after deletion, with everything in them", async () => {
    const { db } = services.database;
    // 还没到期：不删
    expect(await purgeExpiredSpaces(services.database, filesDir, Date.now() + 29 * DAY)).toBe(0);
    expect(await spaceRow(spaceA)).toBeDefined();
    expect(await purgeExpiredSpaces(services.database, filesDir, Date.now() + 31 * DAY)).toBe(1);
    expect(await spaceRow(spaceA)).toBeUndefined();

    const left = async (table: "work_item" | "event_log" | "work_item_type" | "space_member" | "notification") =>
      (await services.database.sql.unsafe(`select count(*)::int as n from ${table} where space_id = $1`, [spaceA]))[0]
        ?.n;
    for (const table of ["work_item", "event_log", "work_item_type", "space_member", "notification"] as const)
      expect(await left(table), table).toBe(0);
    expect(await db.select().from(schema.relationDef).where(eq(schema.relationDef.id, crossDef))).toEqual([]);
    expect(await services.blobs.get(storageKey)).toBeNull();
    // 邻居空间和它的工作项还在
    expect(await spaceRow(spaceB)).toBeDefined();
    expect(await db.select().from(schema.workItem).where(eq(schema.workItem.id, itemB))).toHaveLength(1);

    const res = await get("/api/space-trash", orgAdmin);
    const trash = (await res.json()) as {
      pending: { id: string }[];
      purged: { id: string; name: string; actorName: string | null }[];
    };
    expect(trash.pending.some((p) => p.id === spaceA)).toBe(false);
    expect(trash.purged.find((p) => p.id === spaceA)).toMatchObject({ name: "待删空间", actorName: null });
    expect(trash.purged.find((p) => p.id === spaceC)?.actorName).toBeTruthy();
    // 再跑一次什么都不做（可以安全重试）
    expect(await purgeExpiredSpaces(services.database, filesDir, Date.now() + 31 * DAY)).toBe(0);
  });
});
