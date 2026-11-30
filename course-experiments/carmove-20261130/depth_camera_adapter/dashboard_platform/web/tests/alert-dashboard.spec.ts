import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function dashboard(page: Page, hasCandidate = true) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.addInitScript(() => localStorage.setItem("dashboard_token", "dashboard-test"));
  await page.routeWebSocket(/\/ws\//, () => {});
  let pending = hasCandidate;
  let registered = false;
  const requests: string[] = [];
  const candidate = { id: "b".repeat(32), detected_at: "20261129_093416_000001", label: "head", confidence: .44,
    image_url: "/api/alerts/" + "b".repeat(32) + "/image", bbox: [1,2,3,4] };
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    requests.push(url.pathname + url.search);
    if (path === "/api/system/status") return route.fulfill({ json: { agent_online: true, board_online: true, model_status: { running: false } } });
    if (path === "/api/maps") return route.fulfill({ json: { items: [] } });
    if (path === "/api/camera/status") return route.fulfill({ json: { enabled: false, connected: false } });
    if (path === "/api/alerts/inbox") return route.fulfill({ json: pending ? [candidate] : [] });
    if (path === "/api/alerts/messages") return route.fulfill({ json: { items: [], total: 0, unread: 0 } });
    if (path === "/api/alerts/summary") return route.fulfill({ json: { pending: pending ? 1 : 0, registered: registered ? 1 : 0, today_registered: registered ? 1 : 0, auto_registered: 0, manual_confirmed: registered ? 1 : 0 } });
    if (path === "/api/alerts/updates" || path === "/api/alerts/recent") return route.fulfill({ json: [] });
    if (path === "/api/alerts/dashboard") {
      const period = url.searchParams.get("period") || "today";
      return route.fulfill({ json: { period, start: "2026-11-29", end: "2026-11-29", threshold: .6, device_name: "jetson-nano",
        summary: { pending: pending ? 1 : 0, registered: registered ? 1 : 0, auto_registered: 0, manual_confirmed: registered ? 1 : 0 },
        trend_unit: "hour", trend: Array.from({length:24}, (_,hour) => ({ label: `${String(hour).padStart(2,"0")}:00`, count: registered && hour === 9 ? 1 : 0 })),
        items: registered ? [{ ...candidate, review_mode: "manual", registered_at: "2026-11-29T01:40:00+00:00" }] : [],
        total: registered ? 1 : 0, page: 1, page_size: 10, updated_at: "2026-11-29T01:40:00+00:00" } });
    }
    if (path.endsWith("/confirm")) { pending = false; registered = true; return route.fulfill({ json: { id: candidate.id, review_mode: "manual" } }); }
    if (path.endsWith("/ignore")) { pending = false; return route.fulfill({ json: { id: candidate.id, ignored: true } }); }
    if (path === "/api/alerts/export") return route.fulfill({ contentType: "text/csv", body: "\ufeff告警编号,设备,置信度\r\n真实记录,jetson-nano,0.44\r\n" });
    if (path.endsWith("/image")) return route.fulfill({ status: 404, body: "test image unavailable" });
    return route.fulfill({ json: {} });
  });
  await page.goto("/#alerts-dashboard");
  return requests;
}

test("zero registered records use a neutral empty ring and hourly zero axis", async ({ page }) => {
  await dashboard(page, false);
  const ring = page.getByRole("img", { name: "暂无登记数据" });
  await expect(ring).toBeVisible();
  expect(await ring.evaluate(el => getComputedStyle(el).backgroundImage)).toBe("none");
  await expect(page.getByText("00", { exact: true })).toBeVisible();
  await expect(page.getByText("23", { exact: true })).toBeVisible();
  await expect(page.getByText("暂无待复核告警", { exact: true })).toBeVisible();
  await expect(page).toHaveTitle("告警看板 - CarMove 无人设备控制台");
  await expect(page.locator(".workspace-heading .workspace-device-status")).toHaveCount(0);
});

test("pending candidates can be confirmed directly on the dashboard", async ({ page }, testInfo) => {
  await dashboard(page);
  await expect(page.getByRole("button", { name: "确认告警", exact: true })).toBeVisible();
  await expect(page.getByText("图片不可用", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("cell", { name: "0.44", exact: true })).toBeVisible();
  const stats = await page.locator(".alert-stat-strip").boundingBox();
  const business = await page.locator(".alert-business-grid").boundingBox();
  expect(Math.abs(stats!.width - business!.width)).toBeLessThan(2);
  await page.screenshot({ path: testInfo.outputPath("compact-dashboard-pending.png"), animations: "disabled" });
  await page.getByRole("button", { name: "确认告警", exact: true }).click();
  await expect(page.getByText("暂无待复核告警", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /^已登记/ }).click();
  await expect(page.getByRole("cell", { name: "人工确认", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("compact-dashboard-registered.png"), animations: "disabled" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.screenshot({ path: testInfo.outputPath("compact-dashboard-dark.png"), animations: "disabled" });
});

test("ignoring a candidate does not create a registered row", async ({ page }) => {
  await dashboard(page);
  await page.getByRole("button", { name: "误报忽略", exact: true }).click();
  await page.getByRole("tab", { name: /^已登记/ }).click();
  await expect(page.getByText("当前范围暂无已登记记录", { exact: true })).toBeVisible();
});

test("week filter, manual refresh and CSV export call actual endpoints", async ({ page }) => {
  const requests = await dashboard(page);
  await page.getByRole("button", { name: "近7天", exact: true }).click();
  await expect.poll(() => requests.filter(url => url.includes("/api/alerts/dashboard?period=week")).length).toBeGreaterThan(0);
  await page.getByRole("button", { name: "手动刷新", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出已登记", exact: true }).click();
  const file = await download;
  const csv = await readFile((await file.path())!, "utf8");
  expect(csv).toContain("真实记录,jetson-nano,0.44");
  expect(requests.some(url => url.includes("/api/alerts/export?period=week"))).toBe(true);
});

test("custom date range is validated and applied to the query", async ({ page }) => {
  const requests = await dashboard(page);
  await page.getByRole("button", { name: "自定义", exact: true }).click();
  await page.getByLabel("开始日期", { exact: true }).fill("2026-11-29");
  await page.getByLabel("结束日期", { exact: true }).fill("2026-11-28");
  await page.getByRole("button", { name: "应用范围", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("不超过31天");
  await page.getByLabel("开始日期", { exact: true }).fill("2026-11-28");
  await page.getByLabel("结束日期", { exact: true }).fill("2026-11-29");
  await page.getByRole("button", { name: "应用范围", exact: true }).click();
  await expect.poll(() => requests.some(url => url.includes("period=custom&start=2026-11-28&end=2026-11-29"))).toBe(true);
});

test("unavailable dashboard displays an error instead of fabricated zero counts", async ({ page }) => {
  await dashboard(page);
  await page.route("**/api/alerts/dashboard?**", route => route.fulfill({ status: 503, json: { detail: "告警服务暂不可用" } }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("告警服务暂不可用");
  await expect(page.locator(".alert-stat-strip")).toHaveCount(0);
});
