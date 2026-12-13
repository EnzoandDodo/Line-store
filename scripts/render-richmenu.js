// 把 assets/richmenu-dstudio.html 轉成 LINE 圖文選單圖片（2500×1686 JPEG，1MB 以內）
// 用法：node scripts/render-richmenu.js [輸入 html] [輸出 jpg]
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const input = path.resolve(process.argv[2] || path.join(here, '..', 'assets', 'richmenu-dstudio.html'));
const output = path.resolve(process.argv[3] || input.replace(/\.html$/, '.jpg'));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 2500, height: 1686 }, deviceScaleFactor: 1 });
await page.goto(`file://${input}`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
for (const quality of [90, 82, 74, 66]) {
  await page.screenshot({ path: output, type: 'jpeg', quality });
  if (fs.statSync(output).size < 1000 * 1000) break;
}
await browser.close();
console.log(`✅ ${output}（${Math.round(fs.statSync(output).size / 1024)} KB）`);
