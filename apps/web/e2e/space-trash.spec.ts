import { expect, type Page, test } from "@playwright/test";
import {
  addMember,
  createSpace,
  openSettings,
  PASSWORD,
  registerColleague,
  screenshotBothThemes,
  signInOrgAdmin,
  signUp,
} from "./helpers";

async function deleteSpace(page: Page, space: string, screenshot = false) {
  await openSettings(page, "空间信息");
  await page.getByRole("button", { name: "删除空间" }).click();
  const dialog = page.locator("[role=dialog][aria-modal=true]");
  const confirm = dialog.getByRole("button", { name: "删除空间" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(`输入空间名称「${space}」确认`).fill(space);
  await expect(confirm).toBeDisabled();
  await dialog.getByText("我已知悉删除空间的影响").click();
  if (screenshot) await screenshotBothThemes(page, "space-delete-dialog");
  await confirm.click();
  await expect(page.getByRole("heading", { name: "我的空间" })).toBeVisible();
}

test("space admins delete a space, undo it, and org admins purge it from the recycle bin", async ({
  page,
  browser,
}) => {
  const suffix = `${Date.now()}`;
  const space = `回收 ${suffix}`;
  await registerColleague(`lin-trash-${suffix}@example.com`, "Lin");
  await signUp(page, "Pascal", `trash-${suffix}@example.com`);
  await createSpace(page, space);
  await addMember(page, `lin-trash-${suffix}@example.com`, "Lin");

  // 删除：要输入空间名并勾选已知悉；删除后只在「已删除的空间」里
  await deleteSpace(page, space, true);
  const deleted = page.getByRole("list", { name: "已删除的空间" });
  await expect(deleted.getByRole("listitem").filter({ hasText: space })).toContainText("30 天后彻底删除");
  await expect(page.getByRole("link", { name: space })).toHaveCount(1);
  await screenshotBothThemes(page, "space-trash-my-spaces");

  // 成员看不到这个空间了
  const other = await browser.newContext();
  const lin = await other.newPage();
  await lin.goto("/login");
  await lin.getByLabel("邮箱").fill(`lin-trash-${suffix}@example.com`);
  await lin.getByLabel("密码").fill(PASSWORD);
  await lin.getByRole("button", { name: "登录", exact: true }).click();
  await expect(lin.getByRole("heading", { name: "我的空间" })).toBeVisible();
  await expect(lin.getByRole("link", { name: space })).toHaveCount(0);

  // 管理员还能进去，顶部有提示，可以撤销
  await deleted.getByRole("link", { name: space }).click();
  const banner = page.getByRole("region", { name: "空间已删除" });
  await expect(banner).toContainText("将彻底删除");
  await screenshotBothThemes(page, "space-trash-banner");
  await banner.getByRole("button", { name: "撤销删除" }).click();
  await expect(banner).toHaveCount(0);
  await expect(lin.getByRole("link", { name: space })).toBeVisible();
  await other.close();

  // 再删一次，企业管理员在空间回收站里提前彻底删除
  await deleteSpace(page, space);
  const admin = await (await browser.newContext()).newPage();
  await signInOrgAdmin(admin);
  await admin.goto("/admin/spaceTrash");
  const pending = admin
    .getByRole("list", { name: "待彻底删除的空间" })
    .getByRole("listitem")
    .filter({ hasText: space });
  await expect(pending).toContainText("Pascal 删除于");
  await screenshotBothThemes(admin, "space-trash-admin");
  await pending.getByRole("button", { name: "彻底删除" }).click();
  await admin.locator("[data-popconfirm]").getByRole("button", { name: "彻底删除" }).click();
  await expect(pending).toHaveCount(0);
  await expect(admin.getByRole("list", { name: "已彻底删除的空间" })).toContainText(space);
  await screenshotBothThemes(admin, "space-trash-admin-purged");
  await expect(page.getByRole("link", { name: space })).toHaveCount(0);
});
