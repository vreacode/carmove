// Infrastructure check only: no application page, APIs, or course assertions.
import { chromium } from '@playwright/test';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const outputDir = process.argv[2];
if (!outputDir) throw new Error('Missing isolated recording check directory');
await mkdir(outputDir, { recursive: true });
let browser;
const result = { kind: '录屏依赖检查，非正式课程测试', ready: false };
try {
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 640, height: 360 },
    recordVideo: { dir: outputDir, size: { width: 640, height: 360 } },
  });
  const page = await context.newPage();
  await page.setContent('<title>Recording dependency check</title><p>Recording dependency check only</p>');
  await page.waitForTimeout(500);
  const video = page.video();
  await context.close();
  if (!video) throw new Error('No video output');
  const filename = await video.path();
  const bytes = await readFile(filename);
  if (bytes.subarray(0, 4).toString('hex') !== '1a45dfa3') throw new Error('Video output is not WebM');
  result.ready = true;
  result.video = filename;
  result.videoBytes = (await stat(filename)).size;
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await writeFile(path.join(outputDir, 'recording-check.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify(result));
}
