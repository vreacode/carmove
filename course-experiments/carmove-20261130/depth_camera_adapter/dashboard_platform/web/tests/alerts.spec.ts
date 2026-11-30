import { expect, test, type Page, type Route, type WebSocketRoute } from "@playwright/test";

const token = "alerts-test-token";
const candidate = {
  id: "a".repeat(32),
  detected_at: "20261128_153134_070957",
  received_at: new Date().toISOString(),
  label: "head",
  confidence: 0.59,
  bbox: [10, 20, 80, 120],
  image_url: `/api/alerts/${"a".repeat(32)}/image`,
};

async function openConsole(page: Page, online = false) {
  await page.addInitScript((value: string) => localStorage.setItem("dashboard_token", value), token);
  await page.routeWebSocket(/\/ws\//, (_socket: WebSocketRoute) => { /* Keep mocked connection open. */ });
  let read = false;
  let pending = true;
  let registered = false;
  await page.route("**/api/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/system/status") {
      await route.fulfill({ json: { agent_online: online, board_online: online, model_status: { running: false } } });
    } else if (path === "/api/alerts/inbox") {
      await route.fulfill({ json: pending ? [candidate] : [] });
    } else if (path === "/api/alerts/summary") {
      await route.fulfill({ json: { pending: pending ? 1 : 0, registered: registered ? 1 : 0, today_registered: registered ? 1 : 0, auto_registered: 0, manual_confirmed: registered ? 1 : 0 } });
    } else if (path === "/api/alerts/recent") {
      await route.fulfill({ json: registered ? [{ ...candidate, review_mode: "manual", registered_at: new Date().toISOString() }] : [] });
    } else if (path === "/api/alerts/dashboard") {
      await route.fulfill({ json: { period: "today", start: "2026-11-29", end: "2026-11-29", threshold: .6, device_name: "jetson-nano",
        summary: { pending: pending ? 1 : 0, registered: registered ? 1 : 0, auto_registered: 0, manual_confirmed: registered ? 1 : 0 },
        trend: Array.from({length:24}, (_,index) => ({ label: `${String(index).padStart(2,"0")}:00`, count: 0 })), trend_unit: "hour",
        items: registered ? [{ ...candidate, review_mode: "manual", registered_at: new Date().toISOString() }] : [],
        total: registered ? 1 : 0, page: 1, page_size: 10, updated_at: new Date().toISOString() } });
    } else if (path === "/api/alerts/messages" || path === "/api/alerts/messages/read") {
      if (path.endsWith("/read")) read = true;
      await route.fulfill({ json: { items: pending || registered ? [{ ...candidate, notification_kind: "pending", message_state: registered ? "manual" : "pending", message_at: candidate.received_at, read }]: [], total: pending || registered ? 1 : 0, unread: !read && (pending || registered) ? 1 : 0 } });
    } else if (path.endsWith("/confirm") && request.method() === "POST") {
      pending = false;
      registered = true;
      await route.fulfill({ json: { ...candidate, review_mode: "manual" } });
    } else if (path.endsWith("/ignore") && request.method() === "POST") {
      pending = false;
      await route.fulfill({ json: { id: candidate.id, ignored: true } });
    } else if (path.includes("/image")) {
      await route.fulfill({ status: 404, body: "test image omitted" });
    } else if (path === "/api/maps") {
      await route.fulfill({ json: { items: [] } });
    } else if (path.includes("gallery")) {
      await route.fulfill({ json: { items: [] } });
    } else if (path === "/api/camera/status") {
      await route.fulfill({ json: { enabled: false, connected: false } });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  await page.goto("/#live");
}

test("keeps the unread bell beside device status and the inbox notification only", async ({ page }, testInfo) => {
  await openConsole(page);
  const navigation = page.getByRole("navigation", { name: "功能页面" });
  await expect(navigation.getByRole("button").nth(2)).toHaveText("告警看板");
  await expect(navigation.getByRole("button", { name: /告警收件箱/ })).toHaveCount(0);
  const inboxButton = page.getByRole("button", { name: "打开告警收件箱，1 条未读消息", exact: true });
  await expect(inboxButton).toBeVisible();
  await expect(inboxButton.locator(".alert-inbox-fab-badge")).toHaveText("1");
  const box = await inboxButton.boundingBox();
  const footer = await page.locator(".sidebar-footer").boundingBox();
  const deviceState = await page.locator(".sidebar-footer").getByText("等待设备连接", { exact: true }).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(deviceState!.x + deviceState!.width);
  expect(box!.x + box!.width).toBeLessThanOrEqual(footer!.x + footer!.width + 1);
  expect(box!.y).toBeGreaterThanOrEqual(footer!.y);
  expect(box!.y + box!.height).toBeLessThanOrEqual(footer!.y + footer!.height + 1);
  await page.screenshot({ path: testInfo.outputPath("floating-inbox.png") });
  await inboxButton.click();
  await expect(page.getByRole("heading", { name: "安全帽检测消息" })).toBeVisible();
  await expect(page.getByText("检测到疑似未佩戴安全帽").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "确认并入库" })).toHaveCount(0);
  await expect(page.locator(".alert-inbox-fab-badge")).toHaveCount(0);
});

test("manual confirmation moves a candidate into the dashboard record list", async ({ page }, testInfo) => {
  await openConsole(page, true);
  await page.getByRole("button", { name: "打开告警收件箱，1 条未读消息", exact: true }).click();
  const inboxButton = page.getByRole("button", { name: "打开告警收件箱，暂无未读消息", exact: true });
  await expect(inboxButton).toBeVisible();
  await expect(inboxButton.locator(".alert-inbox-fab-badge")).toHaveCount(0);
  await page.getByRole("button", { name: "告警看板" }).click();
  await page.getByRole("button", { name: "确认告警", exact: true }).click();
  await expect(page.getByText("暂无待复核告警", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /^已登记/ }).click();
  await expect(page.getByRole("heading", { name: "告警处理台" })).toBeVisible();
  await expect(inboxButton).toBeVisible();
  await expect(page.getByText("人工确认", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("dashboard-navigation.png") });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.screenshot({ path: testInfo.outputPath("device-status-dark.png") });
});
