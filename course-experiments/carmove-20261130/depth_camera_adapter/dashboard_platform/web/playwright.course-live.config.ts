import { defineConfig } from '@playwright/test';
import path from 'node:path';

const output = process.env.COURSE_LIVE_DIR;
if (!output) throw new Error('请使用 run-course-live.ps1 创建独立的正式测试结果目录。');
const baseURL = process.env.COURSE_LIVE_URL || 'http://10.16.16.2:8081';
const address = new URL(baseURL);
if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password ||
    address.pathname !== '/' || address.search || address.hash) {
  throw new Error('控制台地址必须为完整的 http(s)://主机:端口，不包含路径、密码或参数。');
}

export default defineConfig({
  testDir: './course-tests',
  testMatch: 'car-live-login.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  outputDir: path.join(output, 'artifacts'),
  preserveOutput: 'always',
  reporter: [
    ['line'],
    ['junit', { outputFile: path.join(output, 'junit.xml') }],
    ['json', { outputFile: path.join(output, 'playwright-result.json') }],
  ],
  use: {
    baseURL: address.origin,
    viewport: { width: 1600, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    // Live trace can retain authentication payloads. Keep only masked UI evidence.
    trace: 'off',
    video: process.env.COURSE_LIVE_VIDEO === '1'
      ? { mode: 'on', size: { width: 1600, height: 900 } } : 'off',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      slowMo: 300,
    },
  },
  // No webServer: this scenario accesses the actual car server.
});
