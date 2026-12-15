import { expect, type Page, test } from "@playwright/test";
import {
  addMember,
  createSpace,
  openSettings,
  PASSWORD,
  registerColleague,
  screenshotBothThemes,
  signUp,
} from "./helpers";

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "我的空间" })).toBeVisible();
}

test("people outside a space apply to join, and approvers let them in", async ({ page, browser }) => {
  const suffix = `${Date.now()}`;
  const space = `交付 ${suffix}`;
  const linEmail = `lin-join-${suffix}@example.com`;
  await registerColleague(linEmail, "Lin");
  await registerColleague(`wei-join-${suffix}@example.com`, "Wei");
  await signUp(page, "Pascal", `join-${suffix}@example.com`);
  await createSpace(page, space);
  const spaceId = /\/spaces\/([^/]+)/.exec(page.url())?.[1];
  expect(spaceId).toBeTruthy();
  await addMember(page, `wei-join-${suffix}@example.com`, "Wei");

  // 空间信息里设置审批人：默认是创建人，再加上 Wei
  await openSettings(page, "空间信息");
  const approvers = page.getByRole("list", { name: "审批人" });
  await expect(approvers).toContainText("Pascal");
  await page.getByRole("button", { name: "设置审批人" }).click();
  await page.getByRole("list", { name: "设置审批人 候选" }).getByRole("button", { name: /Wei/ }).click();
  await page.keyboard.press("Escape");
  await expect(approvers).toContainText("Wei");
  await screenshotBothThemes(page, "space-join-approvers");

  // Lin 不是成员，打开空间链接看到申请页
  const other = await browser.newContext();
  const lin = await other.newPage();
  await signIn(lin, linEmail);
  await lin.goto(`/spaces/${spaceId}/home`);
  const apply = lin.getByRole("region", { name: "申请加入空间" });
  await expect(apply.getByRole("heading", { name: `申请加入「${space}」` })).toBeVisible();
  await expect(apply.getByRole("button", { name: "提交申请" })).toBeDisabled();
  await apply.getByLabel("申请理由").fill("我负责这个项目的验收测试，需要跟进缺陷。");
  await screenshotBothThemes(lin, "space-join-apply");
  await apply.getByRole("button", { name: "提交申请" }).click();
  await expect(apply.getByRole("heading", { name: "已提交申请，等待审批" })).toBeVisible();
  await expect(apply).toContainText("我负责这个项目的验收测试");
  await screenshotBothThemes(lin, "space-join-pending");

  // Pascal 收到通知，点进去就是权限页的加入申请
  await page.getByRole("button", { name: /^通知（1 条未读）/ }).click();
  await page.getByRole("list", { name: "通知列表" }).getByText(`Lin 申请加入空间「${space}」`).click();
  const pending = page.getByRole("list", { name: "待处理的加入申请" });
  await expect(pending.getByRole("listitem")).toContainText("我负责这个项目的验收测试");
  await screenshotBothThemes(page, "space-join-requests");
  await pending.getByRole("button", { name: "同意Lin" }).click();
  await expect(page.getByRole("list", { name: "成员列表" }).getByText("Lin", { exact: true })).toBeVisible();
  await expect(page.getByText("没有待处理的申请。")).toBeVisible();

  // Lin 进来了，也收到了结果通知
  await expect(lin.getByRole("heading", { name: "空间主页" })).toBeVisible({ timeout: 15_000 });
  await lin.getByRole("button", { name: /^通知（1 条未读）/ }).click();
  await expect(lin.getByRole("list", { name: "通知列表" })).toContainText(`Pascal 同意了你加入空间「${space}」的申请`);
  await other.close();
});
