import { expect, type Page, test } from "@playwright/test";
import {
  addMember,
  choose,
  createItem,
  demoSpace,
  openItems,
  registerColleague,
  screenshotBothThemes,
} from "./helpers";

const dialog = (page: Page) => page.locator("[role=dialog][aria-modal=true]");

test("metrics group people dimensions by the teams they belong to", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const lin = `Lin${suffix}`;
  await registerColleague(`lin-mteam-${suffix}@example.com`, lin);
  await demoSpace(page, "Pascal", `mteam-${suffix}@example.com`, `团队度量 ${suffix}`);
  await addMember(page, `lin-mteam-${suffix}@example.com`, lin);
  await openItems(page, "项目");
  await createItem(page, "面霜立项", { roles: [`技术负责人：${lin}`] });
  await openItems(page, "项目");
  await createItem(page, "精华立项", { roles: ["技术负责人：Pascal"] });

  // 团队「前端」里只有 Lin，Pascal 不在任何团队
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "团队", exact: true }).click();
  await page.getByRole("button", { name: "新建团队" }).first().click();
  await dialog(page).getByLabel("团队名称").fill(`前端 ${suffix}`);
  await dialog(page).getByRole("button", { name: "选择成员" }).click();
  await page
    .getByRole("list", { name: "选择成员 候选" })
    .getByRole("button", { name: new RegExp(lin) })
    .click();
  await page.keyboard.press("Escape");
  await dialog(page).getByRole("button", { name: "创建" }).click();
  await expect(dialog(page)).toHaveCount(0);

  // 度量：按「技术负责人」角色分组，统计到所属团队
  await page.goto("/");
  await page.getByRole("link", { name: `团队度量 ${suffix}` }).click();
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "度量" }).click();
  await page.getByRole("button", { name: "新建图表" }).first().click();
  const editor = dialog(page);
  await editor.getByLabel("图表名称").fill("开发团队分布");
  await choose(editor.getByLabel("数据来源"), { label: "项目" });
  await choose(editor.getByLabel("分组维度"), "role:技术负责人");
  const preview = editor.getByRole("region", { name: "预览" });
  await expect(preview).toContainText(lin);
  await choose(editor.getByLabel("统计到"), "team");
  await expect(preview).toContainText(`前端 ${suffix}`);
  await expect(preview).toContainText("未加入团队");
  await expect(preview).not.toContainText(lin);
  await screenshotBothThemes(page, "metrics-team-editor");
  await editor.getByRole("button", { name: "保存" }).click();
  await expect(editor).toBeHidden();

  const card = page.getByRole("region", { name: "开发团队分布" });
  await expect(card).toContainText(`前端 ${suffix}`);
  await screenshotBothThemes(page, "metrics-team-chart");

  // 改回统计到人员
  await card.hover();
  await card.getByRole("button", { name: "编辑图表 开发团队分布" }).click();
  await choose(editor.getByLabel("统计到"), "person");
  await expect(preview).toContainText(lin);
  await expect(preview).not.toContainText("未加入团队");
});
