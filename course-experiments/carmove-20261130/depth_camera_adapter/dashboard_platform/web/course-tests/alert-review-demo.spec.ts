import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

test('网页功能：查看模拟抓拍并忽略候选，核对列表和统计', async ({ page }, info) => {
  const resultDir = process.env.COURSE_DEMO_DIR!;
  const image = await readFile(new URL('./fixtures/candidate.svg', import.meta.url));
  const candidate = {
    id: 'e'.repeat(32), detected_at: '20261129_093416_000001',
    label: 'head', confidence: 0.44, bbox: [402, 122, 558, 287],
    image_url: `/api/alerts/${'e'.repeat(32)}/image`,
  };
  let pending = true;
  let ignoreCalls = 0;
  let completed = false;
  const externalRequests: string[] = [];
  const localFontStubs: string[] = [];
  const pageErrors: string[] = [];
  const steps: Array<{ name: string; observed: string }> = [];
  const actual: Record<string, unknown> = {};
  page.on('pageerror', error => pageErrors.push(error.message));
  // Fresh browser context and mock token. Every API is fulfilled locally.
  await page.addInitScript(() => localStorage.setItem('dashboard_token', 'isolated-course-demo'));
  await page.routeWebSocket(/.*/, () => { /* No real WebSocket connection. */ });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
    // The app HTML references Google Fonts. Fulfill its stylesheet locally;
    // the demo uses installed fallback fonts and never downloads remote fonts.
    if (url.origin === 'https://fonts.googleapis.com' && url.pathname === '/css2') {
      localFontStubs.push(url.origin + url.pathname);
      return route.fulfill({ contentType: 'text/css', body: '/* isolated demo: system fallback fonts */' });
    }
    if (url.origin !== 'http://127.0.0.1:5187') {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    const name = url.pathname;
    if (!name.startsWith('/api/')) return route.continue();
    if (name.endsWith('/image')) return route.fulfill({ contentType: 'image/svg+xml', body: image });
    if (name === `/api/alerts/${candidate.id}/ignore` && route.request().method() === 'POST') {
      ignoreCalls += 1;
      pending = false;
      return route.fulfill({ json: { id: candidate.id, ignored: true } });
    }
    if (route.request().method() !== 'GET') return route.fulfill({ status: 405, json: { detail: '本演示只允许忽略模拟候选。' } });
    if (name === '/api/system/status') return route.fulfill({ json: {
      agent_online: true, board_online: true, board_name: '隔离测试设备', model_status: { running: false },
    } });
    if (name === '/api/alerts/inbox') return route.fulfill({ json: pending ? [candidate] : [] });
    if (name === '/api/alerts/messages') return route.fulfill({ json: { items: [], total: 0, unread: 0 } });
    if (name === '/api/alerts/summary') return route.fulfill({ json: {
      pending: pending ? 1 : 0, registered: 0, today_registered: 0, auto_registered: 0, manual_confirmed: 0,
    } });
    if (name === '/api/alerts/dashboard') return route.fulfill({ json: {
      period: 'today', start: '2026-11-29', end: '2026-11-29', threshold: 0.60,
      device_name: '隔离测试设备',
      summary: { pending: pending ? 1 : 0, registered: 0, auto_registered: 0, manual_confirmed: 0 },
      trend: Array.from({ length: 24 }, (_, hour) => ({ label: `${String(hour).padStart(2, '0')}:00`, count: 0 })),
      trend_unit: 'hour', items: [], total: 0, page: 1, page_size: 10,
      updated_at: '2026-11-29T01:34:16+00:00',
    } });
    if (name === '/api/maps' || name.includes('gallery')) return route.fulfill({ json: { items: [] } });
    if (name === '/api/alerts/recent' || name === '/api/alerts/updates') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });

  async function showStep(name: string, observed: string) {
    steps.push({ name, observed });
    console.log(`[演示步骤 ${steps.length}] ${name}：${observed}`);
    await page.evaluate(label => {
      let badge = document.getElementById('course-demo-label');
      if (!badge) {
        badge = document.createElement('div');
        badge.id = 'course-demo-label';
        badge.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:8px 16px;background:#13273d;color:#fff;font:14px Microsoft YaHei,sans-serif;pointer-events:none;text-align:center';
        document.body.appendChild(badge);
      }
      badge.textContent = `Playwright 课程演示｜模拟接口·隔离数据｜${label}`;
    }, name);
    await page.waitForTimeout(4000); // Pause only to make the saved demonstration readable.
  }

  try {
    await test.step('显示一条模拟待复核记录', async () => {
      await page.goto('/#alerts-dashboard');
      await expect(page.getByRole('heading', { name: '告警处理台' })).toBeVisible();
      await expect(page.getByRole('button', { name: '误报忽略', exact: true })).toHaveCount(1);
      await expect(page.locator('.alert-stat-cell').first().locator('strong')).toHaveText('1');
      actual.pendingBefore = Number(await page.locator('.alert-stat-cell').first().locator('strong').innerText());
      await showStep('1 / 5 打开看板', '待复核1条，已登记0条');
      await page.screenshot({ path: path.join(resultDir, '01_before.png') });
    });
    await test.step('打开抓拍并验证可见图像', async () => {
      await page.getByRole('button', { name: '查看抓拍详情', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '抓拍详情' });
      await expect(dialog).toBeVisible();
      const snapshot = dialog.getByRole('img', { name: '安全帽检测候选画面' });
      await expect(snapshot).toBeVisible();
      await expect.poll(() => snapshot.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
      actual.imageShown = true;
      await showStep('2 / 5 查看模拟抓拍', '详情弹窗和测试图像已显示');
      await page.screenshot({ path: path.join(resultDir, '02_evidence.png') });
    });
    await test.step('关闭抓拍并忽略测试候选', async () => {
      await page.getByRole('button', { name: '关闭抓拍详情', exact: true }).click();
      await showStep('3 / 5 执行误报忽略', '将点击模拟候选的忽略按钮');
      await page.getByRole('button', { name: '误报忽略', exact: true }).click();
      await expect(page.getByText('暂无待复核告警', { exact: true })).toBeVisible();
      await expect(page.locator('.alert-stat-cell').first().locator('strong')).toHaveText('0');
      actual.pendingAfter = Number(await page.locator('.alert-stat-cell').first().locator('strong').innerText());
      actual.ignoreRequests = ignoreCalls;
      expect(ignoreCalls).toBe(1);
      await showStep('4 / 5 核对处理结果', '候选已移除，待复核由1降为0');
      await page.screenshot({ path: path.join(resultDir, '03_after.png') });
    });
    await test.step('检查忽略没有生成登记记录', async () => {
      await page.getByRole('tab', { name: /^已登记/ }).click();
      await expect(page.getByText('当前范围暂无已登记记录', { exact: true })).toBeVisible();
      await expect(page.locator('.alert-stat-cell').nth(1).locator('strong')).toHaveText('0');
      actual.registeredAfter = Number(await page.locator('.alert-stat-cell').nth(1).locator('strong').innerText());
      expect(externalRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
      await showStep('5 / 5 检查已登记列表', '已登记仍为0条，断言通过');
      await page.screenshot({ path: path.join(resultDir, '04_registered.png') });
    });
    completed = true;
  } finally {
    await writeFile(path.join(resultDir, 'scenario-result.json'), JSON.stringify({
      scenario: '查看模拟抓拍后忽略候选',
      method: '浏览器功能自动化；有效待复核候选的代表场景',
      executedAt: new Date().toISOString(),
      expected: { pendingBefore: 1, imageShown: true, pendingAfter: 0, ignoreRequests: 1, registeredAfter: 0 },
      actual, completed, steps, pageErrors, externalRequests, localFontStubs,
      scope: '实际React页面＋本地模拟API；未连接小车、未验证真实后台持久化或模型准确率',
      video: '见artifacts目录下的video.webm；录像只包含此独立浏览器页面',
    }, null, 2), 'utf8');
    await info.attach('scenario-result', { path: path.join(resultDir, 'scenario-result.json'), contentType: 'application/json' });
  }
});
