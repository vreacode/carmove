import { defineConfig } from '@playwright/test';
import path from 'node:path';

const resultDir = process.env.COURSE_DEMO_DIR;
if (!resultDir) throw new Error('请通过 run-course-browser-demo.ps1 启动，以保存独立的实验记录。');

export default defineConfig({
  testDir: './course-tests',
  testMatch: 'alert-review-demo.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  outputDir: path.join(resultDir, 'artifacts'),
  preserveOutput: 'always',
  reporter: [
    ['line'],
    ['junit', { outputFile: path.join(resultDir, 'junit.xml') }],
    ['json', { outputFile: path.join(resultDir, 'playwright-result.json') }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:5187',
    viewport: { width: 1366, height: 768 },
    video: { mode: 'on', size: { width: 1366, height: 768 } },
    trace: 'on',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      slowMo: 250,
    },
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5187 --strictPort',
    url: 'http://127.0.0.1:5187',
    reuseExistingServer: false,
    timeout: 60_000,
    env: { VITE_API_BASE: '', BROWSER: 'none' },
  },
});
