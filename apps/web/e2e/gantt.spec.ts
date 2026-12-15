import { dayInTimeZone, dayToIso, WorkCalendar } from "@fp/engine";
import { expect, test } from "@playwright/test";
import { createItem, demoSpace } from "./helpers";

test("plan nodes on the gantt chart: auto schedule, set dates by hand, drag a bar, back to auto", async ({ page }) => {
  const suffix = `${Date.now()}`;
  await demoSpace(page, "Pascal", `gantt-${suffix}@example.com`, `排期 ${suffix}`);
  await createItem(page, "新品 C");

  await page.getByRole("region", { name: "流程" }).getByRole("tab", { name: "甘特图" }).click();
  const row = (name: string) => page.getByRole("row", { name, exact: true });
  const startOf = (name: string) => row(name).getByLabel("计划开始");

  // 自动排期：开始节点是今天，立项提案从今天（或之后第一个工作日）开始
  const calendar = new WorkCalendar();
  const today = dayInTimeZone(Date.now(), "Asia/Shanghai");
  await expect(startOf("开始")).toHaveValue(dayToIso(today));
  await expect(startOf("立项提案")).toHaveValue(dayToIso(calendar.onOrAfter(today)));

  // 手动把立项提案定到至少一周后的一个周二，财务分析顺延到第二天（周三）。
  // 日期要在今天之后：早于开始节点的日期会被排期往后推。
  const tuesday = today + 7 + ((2 - ((today + 4) % 7) + 7) % 7); // 1970-01-01 是周四
  await startOf("立项提案").fill(dayToIso(tuesday));
  await expect(row("立项提案").getByRole("button", { name: "恢复自动" })).toBeVisible();
  await expect(startOf("财务分析（立项）")).toHaveValue(dayToIso(tuesday + 1));

  // 在甘特图上把财务分析的横条往后拖两天
  const canvas = page.getByRole("img", { name: "甘特图" });
  const first = Number(await canvas.getAttribute("data-first-day"));
  const barLeft = (tuesday + 1 - first) * 26;
  // 把横条所在的位置滚进可视区
  await canvas.evaluate((el, left) => {
    const scroller = el.closest(".overflow-auto") as HTMLElement;
    scroller.scrollLeft = left - 200;
  }, barLeft);
  const rows = page.locator("details tbody tr");
  const index = await rows.evaluateAll((trs) =>
    trs.findIndex((tr) => tr.getAttribute("aria-label") === "财务分析（立项）"),
  );
  const box = await canvas.boundingBox();
  if (!box) throw new Error("甘特图没有渲染");
  const x = box.x + barLeft + 13;
  const y = box.y + index * 30 + 15;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 26, y, { steps: 3 });
  await page.mouse.move(x + 52, y, { steps: 3 });
  await page.mouse.up();
  await expect(startOf("财务分析（立项）")).toHaveValue(dayToIso(tuesday + 3));

  // 恢复自动排期
  await row("立项提案").getByRole("button", { name: "恢复自动" }).click();
  await expect(startOf("立项提案")).toHaveValue(dayToIso(calendar.onOrAfter(today)));
});
