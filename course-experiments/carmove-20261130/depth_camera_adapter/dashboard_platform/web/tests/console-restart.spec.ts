import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page, outcome = 'succeeded') {
  let posts = 0;
  let polls = 0;
  await page.addInitScript(() => localStorage.setItem('dashboard_token', 'restart-test'));
  await page.routeWebSocket(/\/ws\//, () => {});
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/system/restart') {
      posts++;
      return route.fulfill({ status: 202, json: { id: 'test-job', state: 'queued', message: '重启任务已提交' } });
    }
    if (path === '/api/system/restart-status') {
      if (!posts) return route.fulfill({ json: { state: 'idle', message: '尚未执行重启' } });
      polls++;
      if (polls === 2) return route.abort('connectionfailed');
      return route.fulfill({ json: { id: 'test-job', state: polls < 2 ? 'starting' : outcome,
        message: polls < 2 ? '正在启动服务' : outcome === 'succeeded' ? '控制台服务已恢复' : '相机未恢复，请检查连接。' } });
    }
    if (path === '/api/system/status') return route.fulfill({ json: { board_online: true, agent_online: true, model_status: { running: false } } });
    if (path === '/api/maps') return route.fulfill({ json: { items: [] } });
    if (path === '/api/alerts/messages') return route.fulfill({ json: { items: [], total: 0, unread: 0 } });
    if (path === '/api/alerts/inbox' || path === '/api/alerts/recent' || path === '/api/alerts/updates') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.goto('/#diagnostics');
  return { posts: () => posts };
}

test('cancel never restarts the console', async ({ page }) => {
  const state = await setup(page);
  await page.getByRole('button', { name: '重启控制台服务', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('检测模型停止后需手动启动');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(state.posts()).toBe(0);
});

test('one request shows progress, survives reconnect and reports success', async ({ page }, testInfo) => {
  const state = await setup(page);
  await page.getByRole('button', { name: '重启控制台服务', exact: true }).click();
  await page.getByRole('button', { name: '确认重启', exact: true }).click();
  await expect(page.getByRole('button', { name: '正在重启…', exact: true })).toBeDisabled();
  await expect(page.locator('.console-restart')).toContainText('控制台服务已恢复', { timeout: 15000 });
  expect(state.posts()).toBe(1);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.screenshot({ path: testInfo.outputPath('diagnostics-restart.png'), animations: 'disabled' });
});

test('restart failure stays visible and allows retry', async ({ page }) => {
  await setup(page, 'failed');
  await page.getByRole('button', { name: '重启控制台服务', exact: true }).click();
  await page.getByRole('button', { name: '确认重启', exact: true }).click();
  await expect(page.locator('.console-restart')).toContainText('相机未恢复', { timeout: 15000 });
  await expect(page.getByRole('button', { name: '重启控制台服务', exact: true })).toBeEnabled();
});

test('backend safety rejection is displayed without claiming a restart', async ({ page }) => {
  await setup(page);
  await page.route('**/api/system/restart', route => route.fulfill({ status: 409, json: { detail: '请先停止录像，再重启控制台。' } }));
  await page.getByRole('button', { name: '重启控制台服务', exact: true }).click();
  await page.getByRole('button', { name: '确认重启', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('请先停止录像');
});
