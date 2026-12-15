import { expect, test } from "@playwright/test";
import { registerColleague, screenshotBothThemes, signInOrgAdmin } from "./helpers";

test("org admins sync teams from an org-structure file", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const linEmail = `lin-org-${suffix}@example.com`;
  const wangEmail = `wang-org-${suffix}@example.com`;
  await registerColleague(linEmail, `Lin${suffix}`);
  await registerColleague(wangEmail, `Wang${suffix}`);
  await signInOrgAdmin(page);
  await page.getByRole("button", { name: "账号" }).click();
  await page.getByRole("menuitem", { name: "企业管理" }).click();
  await page.getByRole("tablist", { name: "企业管理" }).getByRole("tab", { name: "组织架构" }).click();
  await expect(page.getByLabel("飞书通讯录")).toContainText("未配置");

  // 导入一份组织架构表：两个部门，一个还没注册的人
  const rd = `研发中心 ${suffix}`;
  const fe = `前端组 ${suffix}`;
  const csv = [
    "姓名,邮箱,部门",
    `Lin${suffix},${linEmail},${rd}/${fe}`,
    `Wang${suffix},${wangEmail},${rd}`,
    `Zhao${suffix},zhao-org-${suffix}@example.com,${rd}/${fe}`,
  ].join("\n");
  await page.getByLabel("组织架构文件").setInputFiles({
    name: "org.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf8"),
  });
  const preview = page.getByLabel("同步预览");
  await expect(preview).toContainText("2 个部门，3 人，其中 2 人对上了 Flowen 账号");
  await expect(preview).toContainText(rd);
  await preview.getByText("1 人还没注册 Flowen").click();
  await expect(page.getByRole("list", { name: "还没注册的人" })).toContainText(`Zhao${suffix}`);
  await screenshotBothThemes(page, "org-sync-preview");

  await preview.getByRole("button", { name: "确认同步" }).click();
  await expect(page.getByText("组织架构已同步")).toBeVisible();
  await expect(page.getByLabel("同步预览")).toHaveCount(0);
  await expect(page.getByLabel("同步状态")).toContainText("文件导入");
  await screenshotBothThemes(page, "org-sync-status");

  // 团队页：同步来的团队带标记，名称、上级和成员不能在这里改
  await page.goto("/teams");
  const tree = page.getByRole("complementary", { name: "团队树" });
  await tree.getByRole("button", { name: new RegExp(`^${rd}`) }).click();
  await expect(page.getByText("组织架构同步").first()).toBeVisible();
  await expect(page.getByRole("button", { name: `删除团队 ${rd}` })).toHaveCount(0);
  await page.getByRole("tab", { name: /含下级团队/ }).click();
  const members = page.getByRole("list", { name: "成员列表" });
  await expect(members).toContainText(`Lin${suffix}`);
  await expect(members).toContainText(`Wang${suffix}`);
  await tree.getByRole("button", { name: new RegExp(`^${fe}`) }).click();
  await screenshotBothThemes(page, "org-sync-team");
});
