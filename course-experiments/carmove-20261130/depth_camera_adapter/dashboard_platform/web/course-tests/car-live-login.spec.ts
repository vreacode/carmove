import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

type Check = {
  id: string; name: string; input: string; expected: string;
  status: 'passed' | 'failed' | 'blocked'; actual: unknown; detail?: string;
};
class UnavailableEvidence extends Error {}

test('实车网页：错误密码、正确登录、视频点云、告警抓拍、收件箱与退出', async ({ page }, info) => {
  const directory = process.env.COURSE_LIVE_DIR!;
  const username = process.env.COURSE_LIVE_USER;
  const password = process.env.COURSE_LIVE_PASSWORD;
  if (!username || !password) throw new Error('缺少运行时账号密码；请从正式测试入口启动。');
  const origin = new URL(process.env.COURSE_LIVE_URL || 'http://10.16.16.2:8081').origin;
  const checks: Check[] = [];
  const blockedWrites: Array<{ method: string; path: string }> = [];
  const apiErrors: Array<{ method: string; path: string; status: number }> = [];
  const pageErrors: string[] = [];
  const sensorFrames: Array<{ seq: number; timestamp: number; points: number; received: number }> = [];
  let authenticated = false;
  let phase = 'initial';
  let evidenceLocation = '';
  const pause = Number(process.env.COURSE_LIVE_PAUSE_MS || 3500);
  function clean(value: string) {
    return value.split(password!).join('[密码已隐藏]')
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/([?&](?:token|password)=)[^\s&"'<>]+/gi, '$1[已隐藏]')
      .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [已隐藏]');
  }
  page.on('pageerror', error => pageErrors.push(clean(error.message)));
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname.startsWith('/api/') && response.status() >= 400 &&
        !(phase === 'invalid-login' && url.pathname === '/api/auth/login' && response.status() === 401)) {
      apiErrors.push({ method: response.request().method(), path: url.pathname, status: response.status() });
    }
  });
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/ws/sensors') return;
    socket.on('framereceived', ({ payload }) => {
      try {
        const packet = JSON.parse(typeof payload === 'string' ? payload : payload.toString());
        if (packet.type === 'sensor_frame' && packet.lidar_online === true &&
            Array.isArray(packet.points) && packet.points.length >= 3) {
          sensorFrames.push({ seq: packet.seq, timestamp: packet.timestamp,
            points: Math.floor(packet.points.length / 3), received: Date.now() });
          if (sensorFrames.length > 50) sensorFrames.shift();
        }
      } catch { /* Not a valid sensor frame; do not treat it as point-cloud evidence. */ }
    });
  });
  // Never supply mock responses: all permitted requests reach the live server.
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const allowedPost = ['/api/auth/login', '/api/stream/webrtc-offer', '/api/alerts/messages/read'];
    if (url.origin === origin && (['GET', 'HEAD', 'OPTIONS'].includes(request.method()) ||
        (request.method() === 'POST' && allowedPost.includes(url.pathname)))) {
      return route.continue();
    }
    blockedWrites.push({ method: request.method(), path: url.pathname });
    return route.abort('blockedbyclient');
  });

  async function banner(label: string) {
    console.log(clean(label));
    if (!page.isClosed()) {
      await page.evaluate(text => {
        let badge = document.getElementById('course-live-label');
        if (!badge) {
          badge = document.createElement('div');
          badge.id = 'course-live-label';
          // Put the overlay in the bottom margin to keep the login/navigation usable.
          badge.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:2147483647;padding:7px;background:#13273d;color:white;text-align:center;font:15px Microsoft YaHei,sans-serif;pointer-events:none';
          document.body.appendChild(badge);
        }
        badge.textContent = text;
      }, `实车网页测试｜真实接口｜${label}`).catch(() => undefined);
    }
  }
  async function check(id: string, name: string, input: string, expected: string,
      action: () => Promise<unknown>, needsLogin = true) {
    const row: Check = { id, name, input, expected, status: 'blocked', actual: '尚未执行' };
    checks.push(row);
    if (needsLogin && !authenticated) { row.detail = '正确登录未通过，不能执行此后续检查'; return; }
    await test.step(`${id} ${name}`, async () => {
      await banner(`${id} ${name}`);
      try {
        row.actual = await action();
        row.status = 'passed';
      } catch (error) {
        row.status = error instanceof UnavailableEvidence ? 'blocked' : 'failed';
        row.detail = clean(error instanceof Error ? error.message : String(error));
        row.actual = row.detail;
      }
      console.log(`[${id}] ${row.status} | ${JSON.stringify(row.actual)}`);
      await banner(`${id} ${name}：${row.status === 'passed' ? '通过' : row.status === 'blocked' ? '未完成' : '失败'}`);
      await page.waitForTimeout(pause);
      await page.screenshot({ path: path.join(directory, `${id}_${row.status}.png`) }).catch(() => undefined);
    });
  }
  async function readJSON(endpoint: string) {
    // Read the token created by the actual login; never inject or save it.
    const token = await page.evaluate(() => localStorage.getItem('dashboard_token'));
    const response = await page.request.get(`${origin}${endpoint}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 15_000,
    });
    expect(response.status(), `${endpoint} 必须正常返回`).toBe(200);
    return response.json();
  }
  try {
    await check('L01', '未登录保护与错误密码', '独立浏览器；正确账号＋一次随机错误密码',
      '未授权接口401；错误登录401；显示错误提示并停留登录页', async () => {
        const response = await page.request.get(`${origin}/api/system/status`, { timeout: 15_000 });
        expect(response.status(), '未登录时不能直接读取系统状态').toBe(401);
        await page.goto(`${origin}/#live`, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        expect(new URL(page.url()).origin).toBe(origin);
        await expect(page.getByRole('heading', { name: '登录控制台', exact: true })).toBeVisible();
        await page.getByRole('textbox', { name: '用户名', exact: true }).fill(username);
        let wrongPassword = `course-invalid-${Date.now()}`;
        if (wrongPassword === password) wrongPassword += '-different';
        await page.getByLabel('密码', { exact: true }).fill(wrongPassword);
        phase = 'invalid-login';
        const rejected = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/login' &&
          r.request().method() === 'POST', { timeout: 15_000 });
        await page.getByRole('button', { name: '登录', exact: true }).click();
        expect((await rejected).status(), '错误密码应被真实服务器拒绝').toBe(401);
        await expect(page.getByRole('alert')).toContainText('用户名或密码不正确');
        await expect(page.getByRole('heading', { name: '登录控制台', exact: true })).toBeVisible();
        phase = 'initial';
        return { anonymousStatus: 401, invalidPasswordStatus: 401, stayedOnLogin: true };
      }, false);

    await check('L02', '正确账号表单登录', '用户已提供的真实账号密码，脚本自动填写（不保存到结果）',
      '登录200，进入实时监控，登录状态由页面正常生成', async () => {
        phase = 'valid-login';
        // Reload if the previous check failed before opening the login form.
        await page.goto(`${origin}/#live`, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        await page.getByRole('textbox', { name: '用户名', exact: true }).fill(username);
        await page.getByLabel('密码', { exact: true }).fill(password);
        const accepted = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/login' &&
          r.request().method() === 'POST', { timeout: 15_000 });
        await page.getByRole('button', { name: '登录', exact: true }).click();
        expect((await accepted).status(), '正确账号密码应登录成功').toBe(200);
        // The compact live layout hides its workspace heading. Check authenticated
        // navigation and the actual live region instead of a layout-only title.
        await expect(page.getByRole('navigation', { name: '功能页面', exact: true })
          .getByRole('button', { name: '实时监控', exact: true })).toBeVisible();
        await expect(page.getByRole('region', { name: '现场视频', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: '退出登录', exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: '登录控制台', exact: true })).toHaveCount(0);
        expect(await page.evaluate(() => Boolean(localStorage.getItem('dashboard_token')))).toBe(true);
        authenticated = true;
        phase = 'authenticated';
        return { loginStatus: 200, realFormUsed: true, tokenCreated: true,
          authenticatedNavigationVisible: true, liveRegionVisible: true, loginFormGone: true };
      }, false);

    await check('L03', '真实设备与可见光视频', '实时监控页；原始可见光通道',
      '设备在线；视频有有效尺寸，WebRTC解码帧持续增加；兼容流只核对加载', async () => {
        const status = await readJSON('/api/system/status');
        expect(status.agent_online, '小车Agent应在线').toBe(true);
        expect(Boolean(status.motion_state?.cruise_active), '请在车辆静止且未巡航时运行此查看测试').toBe(false);
        await page.getByRole('button', { name: '可见光', exact: true }).click();
        const feed = page.locator('.console-feed[data-channel="visible_raw"]');
        await expect(feed.locator('.console-feed-status')).toHaveAttribute('data-state', 'connected', { timeout: 35_000 });
        const video = feed.locator('video');
        if (await video.count()) {
          await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 15_000 }).toBeGreaterThan(0);
          const before = await video.evaluate((v: HTMLVideoElement) => ({
            frames: v.getVideoPlaybackQuality().totalVideoFrames, width: v.videoWidth, height: v.videoHeight,
          }));
          await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames),
            { timeout: 12_000, intervals: [1000] }).toBeGreaterThan(before.frames + 1);
          return { agentOnline: true, transport: 'WebRTC', ...before,
            framesAfter: await video.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames) };
        }
        const image = feed.getByRole('img', { name: '可见光实时画面', exact: true });
        await expect(image).toBeVisible();
        // A multipart MJPEG response can remain open: natural size is the load criterion.
        await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth > 0 && el.naturalHeight > 0)).toBe(true);
        return { agentOnline: true, transport: '兼容MJPEG', loaded: true,
          continuity: '本项仅证明加载成功；连续画面需人工看录屏，不据此计算视频延迟' };
      });

    await check('L04', '真实点云更新', '实时环境点云区域和真实/ws/sensors数据',
      '有非空点云；至少两个不同序号或时间戳；页面显示有效点数', async () => {
        const region = page.getByRole('region', { name: '实时环境点云预览', exact: true });
        await expect(region).toBeVisible();
        await expect(region.locator('[data-live="true"]')).toContainText(/\d+ 点/, { timeout: 25_000 });
        const baseline = sensorFrames.at(-1);
        await expect.poll(() => sensorFrames.filter(f => f.received > (baseline?.received || 0)).length,
          { timeout: 12_000, intervals: [500] }).toBeGreaterThanOrEqual(2);
        const recent = sensorFrames.filter(f => f.received > (baseline?.received || 0));
        expect(new Set(recent.map(f => `${f.seq}/${f.timestamp}`)).size).toBeGreaterThanOrEqual(2);
        expect(Date.now() - recent.at(-1)!.received).toBeLessThan(2500);
        expect(await region.locator('canvas').count(), '三维预览应有实际画布').toBeGreaterThan(0);
        return { display: await region.locator('[data-live="true"]').innerText(),
          samples: recent.slice(-3), receivedDistinctFrames: true };
      });

    await check('L05', '真实告警看板与统计', '导航进入告警看板，选择近7天',
      '读取成功；登记数=自动+人工；界面与同次接口统计一致', async () => {
        await page.getByRole('navigation', { name: '功能页面', exact: true })
          .getByRole('button', { name: '告警看板', exact: true }).click();
        await expect(page.getByRole('heading', { name: '告警处理台', exact: true })).toBeVisible();
        await page.getByRole('button', { name: '近7天', exact: true }).click();
        const data = await readJSON('/api/alerts/dashboard?period=week&page=1&page_size=10');
        const s = data.summary;
        for (const key of ['pending', 'registered', 'auto_registered', 'manual_confirmed']) {
          expect(Number.isInteger(s[key]) && s[key] >= 0, `${key}应为非负整数`).toBe(true);
        }
        expect(s.registered).toBe(s.auto_registered + s.manual_confirmed);
        const expected = [s.pending, s.registered, s.auto_registered, s.manual_confirmed].map(String);
        await expect.poll(() => page.locator('.alert-stat-cell strong').allTextContents(),
          { timeout: 10_000 }).toEqual(expected);
        return { period: 'week', summary: s, note: '若其他人同时登记导致快照变化，应留证后重跑，不能固定旧数量' };
      });

    await check('L06', '查看真实抓拍', '先选已登记；无记录时选择待复核',
      '抓拍弹窗可见，真实图片解码成功；没有记录则未完成', async () => {
        if (!page.url().endsWith('#alerts-dashboard')) {
          await page.getByRole('navigation', { name: '功能页面', exact: true })
            .getByRole('button', { name: '告警看板', exact: true }).click();
        }
        await page.getByRole('button', { name: '近7天', exact: true }).click();
        await page.getByRole('tab', { name: /^已登记/ }).click();
        await expect(page.locator('.alert-stat-cell strong')).toHaveCount(4);
        // Wait for the registered query before deciding whether historical data exists.
        const registered = await readJSON('/api/alerts/dashboard?period=week&page=1&page_size=10');
        if (registered.items.length) {
          evidenceLocation = '近7天已登记';
          await expect(page.locator('.alert-records-table tbody tr')).not.toHaveCount(0);
        } else {
          const candidates = await readJSON('/api/alerts/inbox?limit=500');
          if (!candidates.length) throw new UnavailableEvidence('近7天已登记及待复核均无抓拍；没有执行图片断言，请准备真实记录后重跑');
          await page.getByRole('tab', { name: /^待复核/ }).click();
          evidenceLocation = '待复核';
        }
        await page.locator('.alert-records-table').getByRole('button', { name: '查看抓拍详情', exact: true }).first().click();
        const dialog = page.getByRole('dialog', { name: '抓拍详情', exact: true });
        await expect(dialog).toBeVisible();
        const image = dialog.getByRole('img', { name: '安全帽检测候选画面', exact: true });
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
        const dimensions = await image.evaluate((el: HTMLImageElement) => ({ width: el.naturalWidth, height: el.naturalHeight }));
        return { source: evidenceLocation, decoded: true, ...dimensions,
          semanticJudgment: '只检查抓拍显示；是否实际佩戴安全帽由人工结合场景判断' };
      });

    await check('L07', '打开真实收件箱', '左下角铃铛；高低置信度安全帽通知或合法空态',
      '通知与接口一致；收件箱无确认/忽略按钮；复核保留看板；正常标记已读', async () => {
        const openDialog = page.getByRole('dialog', { name: '抓拍详情', exact: true });
        if (await openDialog.isVisible()) await openDialog.getByRole('button', { name: '关闭抓拍详情', exact: true }).click();
        await page.getByRole('button', { name: /^打开告警收件箱/ }).click();
        await expect(page.getByRole('heading', { name: '安全帽检测消息', exact: true })).toBeVisible();
        const data = await readJSON('/api/alerts/messages?limit=500');
        expect(data.total).toBeGreaterThanOrEqual(data.items.length);
        // Requirement: notify for both confidence branches; review actions stay
        // on the dashboard. A pending notification is not a review action.
        expect(data.items.every((item: { label: string; message_state: string }) =>
          item.label === 'head' && ['pending', 'auto', 'manual'].includes(item.message_state)),
          '通知应为安全帽候选，并使用合法的处理状态').toBe(true);
        const inboxRegion = page.getByRole('region', { name: '告警收件箱', exact: true });
        if (data.items.length) {
          await expect(page.locator('.alert-message-row')).toHaveCount(data.items.length);
          await expect(page.locator('.alert-message-copy > strong')).toHaveText(
            data.items.map(() => '检测到疑似未佩戴安全帽'));
          await expect(inboxRegion.getByRole('button', { name: '查看抓拍详情', exact: true })).toHaveCount(data.items.length);
        } else {
          await expect(page.getByText('暂无安全帽检测消息', { exact: true })).toBeVisible();
        }
        await expect(inboxRegion.getByRole('button', { name: /确认告警|误报忽略|确认并入库|^忽略$/ })).toHaveCount(0);
        await expect.poll(async () => (await readJSON('/api/alerts/messages?limit=500')).unread,
          { timeout: 12_000 }).toBe(0);
        return { total: data.total, displayed: data.items.length, unreadAfterOpen: 0,
          states: Object.fromEntries(['pending', 'auto', 'manual'].map(state =>
            [state, data.items.filter((item: { message_state: string }) => item.message_state === state).length])),
          reviewButtonsInInbox: 0,
          sideEffect: '页面正常将消息标为已读；未确认或忽略任何候选',
          newNotification: '本流程不触发模型生成新告警，不能据此验证新消息去重' };
      });

    await check('L08', '退出并检查客户端登录状态', '点击退出登录',
      '返回登录页；客户端令牌清空；匿名接口仍401', async () => {
        const dialog = page.getByRole('dialog', { name: '抓拍详情', exact: true });
        if (await dialog.isVisible()) await dialog.getByRole('button', { name: '关闭抓拍详情', exact: true }).click();
        await page.getByRole('button', { name: '退出登录', exact: true }).click();
        await expect(page.getByRole('heading', { name: '登录控制台', exact: true })).toBeVisible();
        expect(await page.evaluate(() => localStorage.getItem('dashboard_token'))).toBeNull();
        const response = await page.request.get(`${origin}/api/system/status`, { timeout: 15_000 });
        expect(response.status()).toBe(401);
        authenticated = false;
        return { returnedToLogin: true, clientTokenCleared: true, anonymousStatus: 401,
          limitation: '不代表服务器撤销其他浏览器的令牌' };
      });

    expect(blockedWrites, '发生了范围外写请求，已拦截，请核对记录').toEqual([]);
    expect(pageErrors, '页面出现未处理脚本异常').toEqual([]);
    const incomplete = checks.filter(c => c.status !== 'passed').map(c => `${c.id} ${c.status}: ${c.detail}`);
    expect(incomplete, '只有八项均完成才能将此流程记为通过；失败与未完成均需保留').toEqual([]);
  } finally {
    // Close the isolated context even on failure; no saved browser profile or auth state.
    const result = {
      kind: '用户执行的真实小车浏览器测试结果',
      executedAt: new Date().toISOString(), baseURL: origin, operator: '用户',
      checks, completed: checks.length === 8 && checks.every(c => c.status === 'passed') &&
        !blockedWrites.length && !pageErrors.length,
      blockedWrites, apiErrors, pageErrors, evidenceLocation,
      counts: { passed: checks.filter(c => c.status === 'passed').length,
        failed: checks.filter(c => c.status === 'failed').length, blocked: checks.filter(c => c.status === 'blocked').length },
      scope: '真实表单登录、真实API/视频/点云和已有抓拍；不启动识别、不验证模型准确率或同人去重、不替代云端链路测试',
      knownSideEffect: '登录会建立正常认证状态；打开收件箱会标记消息已读',
    };
    await writeFile(path.join(directory, 'live-checks.json'), JSON.stringify(result, null, 2), 'utf8');
    await info.attach('live-checks', { path: path.join(directory, 'live-checks.json'), contentType: 'application/json' });
    if (authenticated) {
      // Clean up only this new context's local state if the UI logout step could not complete.
      await page.evaluate(() => localStorage.removeItem('dashboard_token')).catch(() => undefined);
    }
  }
});
