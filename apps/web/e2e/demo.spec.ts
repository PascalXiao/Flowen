import { expect, test } from "@playwright/test";
import { addMember, createItem, demoSpace, openItems, registerColleague } from "./helpers";

test("sign up, import the demo template, create a project and see its flow", async ({ page }) => {
  const suffix = `${Date.now()}`;
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await demoSpace(page, "Pascal", `pascal-${suffix}@example.com`, `示例空间 ${suffix}`);

  await createItem(page, "新品 A");
  await expect(page.getByText("探索阶段")).toBeVisible();
  const panel = page.getByRole("main");
  const proposal = panel.getByRole("region", { name: "版本提案" });
  await expect(proposal).toBeVisible();
  await expect(proposal.getByText("Pascal", { exact: true })).toBeVisible();

  // 卡点：关联版本号 没填时不能确认
  await proposal.getByRole("button", { name: "确认完成" }).click();
  await expect(page.getByRole("alert")).toContainText("流转条件还没满足");
  await panel.getByLabel("关联版本号").fill("v2.0");
  await panel.getByLabel("关联版本号").blur();
  await proposal.getByRole("button", { name: "确认完成" }).click();
  await expect(panel.getByRole("region", { name: "预算评估" })).toBeVisible();
  await expect(proposal).toHaveCount(0);

  // 在流程图上选中已完成的节点，回滚到它
  await page.locator(".react-flow__node", { hasText: "版本提案" }).click();
  await panel.getByRole("button", { name: "回滚到此节点" }).click();
  await expect(proposal).toBeVisible();
  await expect(panel.getByRole("region", { name: "预算评估" })).toHaveCount(0);

  // 刷新后数据仍在：来自服务端，而不只是浏览器里的乐观写入
  await page.reload();
  await expect(proposal).toBeVisible();
  await openItems(page);
  await expect(page.getByRole("link", { name: "新品 A" })).toBeVisible();
});

test("add a colleague to the space and assign them a role", async ({ page }) => {
  const suffix = `${Date.now()}`;
  await registerColleague(`lin-${suffix}@example.com`, "Lin");
  await demoSpace(page, "Pascal", `pascal-${suffix}@example.com`, `示例空间 ${suffix}`);
  await addMember(page, `lin-${suffix}@example.com`, "Lin");
  await openItems(page);

  await createItem(page, "新品 B", { roles: ["技术负责人：Pascal", "技术负责人：Lin"] });
  const panel = page.getByRole("main");
  const proposal = panel.getByRole("region", { name: "版本提案" });
  await expect(proposal.getByText("Pascal", { exact: true })).toBeVisible();
  await expect(proposal.getByText("Lin", { exact: true })).toBeVisible();

  // 在工作项上把技术负责人换回 Pascal，进行中的节点负责人跟着变
  await panel.getByRole("button", { name: "设置技术负责人" }).click();
  await page.getByRole("button", { name: "技术负责人：Lin" }).click();
  await expect(page.getByRole("button", { name: "技术负责人：Lin" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(proposal.getByText("Lin", { exact: true })).toHaveCount(0);
  await expect(proposal.getByText("Pascal", { exact: true })).toBeVisible();
});
