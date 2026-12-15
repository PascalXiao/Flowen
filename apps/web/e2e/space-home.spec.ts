import { expect, type Page, test } from "@playwright/test";
import {
  addMember,
  createItem,
  demoSpace,
  openItems,
  PASSWORD,
  registerColleague,
  screenshotBothThemes,
} from "./helpers";

const nav = (page: Page) => page.getByRole("navigation", { name: "主导航" });

test("space admins arrange the space home page, and members land on the same page", async ({ page, browser }) => {
  const suffix = `${Date.now()}`;
  const space = `主页 ${suffix}`;
  await registerColleague(`lin-home-${suffix}@example.com`, "Lin");
  await demoSpace(page, "Pascal", `home-${suffix}@example.com`, space);
  await addMember(page, `lin-home-${suffix}@example.com`, "Lin");
  await openItems(page);
  await createItem(page, "新品 A");
  await openItems(page);
  await page.getByRole("button", { name: "保存为视图" }).click();
  await page.getByLabel("视图名称").fill("全部项目");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("tablist", { name: "视图" }).getByRole("tab", { name: "全部项目" })).toBeVisible();

  // 没配过时是一张空的介绍卡片，列出空间管理员
  await nav(page).getByRole("link", { name: "空间主页" }).click();
  await expect(page.getByRole("heading", { name: "空间主页" })).toBeVisible();
  const intro = page.getByRole("region", { name: "空间介绍" });
  await expect(intro).toContainText("还没有写空间介绍");
  await expect(intro.getByRole("list", { name: "空间管理员" })).toContainText("Pascal");
  await screenshotBothThemes(page, "space-home-empty");

  await page.getByRole("button", { name: "编辑主页" }).click();
  await page.getByRole("button", { name: "设置描述卡片" }).click();
  const dialog = page.locator("[role=dialog][aria-modal=true]");
  await dialog.getByLabel("标题").fill("关于新品空间");
  await dialog.getByLabel("内容").fill("新品从立项到上市都在这里。\n有问题找 Pascal。");
  await dialog.getByRole("button", { name: "确定" }).click();

  await page.getByRole("button", { name: "添加卡片" }).click();
  await page.getByRole("menuitem", { name: "视图" }).click();
  await expect(dialog.getByRole("combobox")).toContainText("全部项目");
  await dialog.getByRole("button", { name: "添加" }).click();

  await page.getByRole("button", { name: "添加卡片" }).click();
  await page.getByRole("menuitem", { name: "人员排期" }).click();
  // 人员排期挪到视图前面，再改成半行
  await page.getByRole("button", { name: "上移人员排期卡片" }).click();
  await page.getByRole("button", { name: "人员排期卡片改为半行" }).click();
  await screenshotBothThemes(page, "space-home-editing");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑主页" })).toBeVisible();

  const cards = page.locator("main section[aria-label]");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toHaveAttribute("aria-label", "关于新品空间");
  await expect(cards.nth(1)).toHaveAttribute("aria-label", "人员排期");
  await expect(cards.nth(2)).toHaveAttribute("aria-label", "全部项目");
  await expect(page.getByRole("region", { name: "关于新品空间" })).toContainText("有问题找 Pascal。");
  const view = page.getByRole("region", { name: "全部项目" });
  await expect(view.getByRole("link", { name: "新品 A" })).toBeVisible();
  await screenshotBothThemes(page, "space-home");
  // 「查看全部」带着视图打开工作项列表（这个视图没有筛选条件，页签上亮的是「全部」）
  await view.getByRole("link", { name: "查看全部" }).click();
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/[^/?]+\?view=/);
  await expect(page.getByRole("grid").getByRole("link", { name: "新品 A" })).toBeVisible();

  // 成员进空间先到主页，看到的是同一份，没有编辑按钮
  const other = await browser.newContext();
  const lin = await other.newPage();
  await lin.goto("/login");
  await lin.getByLabel("邮箱").fill(`lin-home-${suffix}@example.com`);
  await lin.getByLabel("密码").fill(PASSWORD);
  await lin.getByRole("button", { name: "登录", exact: true }).click();
  await lin.getByRole("link", { name: space }).click();
  await expect(lin.getByRole("heading", { name: "空间主页" })).toBeVisible();
  await expect(lin.getByRole("region", { name: "关于新品空间" })).toContainText("新品从立项到上市都在这里");
  await expect(lin.getByRole("region", { name: "全部项目" }).getByRole("link", { name: "新品 A" })).toBeVisible();
  await expect(lin.getByRole("button", { name: "编辑主页" })).toHaveCount(0);
  await other.close();
});
