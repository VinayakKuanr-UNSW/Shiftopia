/**
 * Screenshots the shift-card design board (board.tsx) section by section, at
 * 375, 768 and 1440 px in dark and light. DEV ONLY; needs the dev server on
 * :8080 (`npm run dev`).
 *
 *   node src/test/shift-card-design/shoot.mjs <output-dir>
 *
 * Writes <output-dir>/<section>-<width>-<theme>.png and prints any console
 * errors. BOARD_BROWSER overrides the Chromium binary; by default it uses the
 * cached Playwright headless shell.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = process.argv[2];
if (!OUT) {
  console.error('usage: node src/test/shift-card-design/shoot.mjs <output-dir>');
  process.exit(1);
}
const BROWSER = process.env.BOARD_BROWSER
  ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const WIDTHS = [375, 768, 1440];
const THEMES = ['dark', 'light'];
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: BROWSER });
const errors = [];
for (const theme of THEMES) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({
      viewport: { width, height: 900 },
      deviceScaleFactor: width === 375 ? 2 : 1,
      timezoneId: 'Australia/Sydney',
    });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${theme} ${width}] ${m.text().slice(0, 300)}`); });
    page.on('pageerror', (e) => errors.push(`[${theme} ${width}] PAGEERROR ${String(e).slice(0, 300)}`));
    await page.goto(`http://localhost:8080/shift-card-board.html?theme=${theme}`, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForSelector('[data-board-section]', { timeout: 30000 });
    await page.waitForTimeout(1500);
    const ids = await page.$$eval('[data-board-section]', (els) => els.map((e) => e.id));
    for (const id of ids) {
      await page.locator(`#${id}`).screenshot({ path: `${OUT}/${id}-${width}-${theme}.png` });
    }
    console.log(`${theme} ${width}: ${ids.join(', ')}`);
    await ctx.close();
  }
}
await browser.close();
console.log(errors.length ? `ERRORS:\n${[...new Set(errors)].join('\n')}` : 'no console errors');
