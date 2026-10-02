import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Dedicated Edge profile one level above the repo (see "Microsoft Edge for
// takeover.lnk" on the desktop: --user-data-dir=...\EdgeCache --disable-web-security).
// Reusing it keeps game save data across runs; falls back to a clean Edge, then
// to the bundled chromium when Edge is unavailable.
const EDGE_PROFILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'EdgeCache');

export async function launchBrowser() {
  const { chromium } = await import('playwright');
  const msedge = { channel: 'msedge', args: ['--disable-web-security'] };
  if (process.env.TK_EDGE_PROFILE !== '0') {
    try { return await chromium.launchPersistentContext(EDGE_PROFILE, msedge); } catch (e) {
      console.warn('[e2e] persistent Edge profile unavailable, falling back:', e.message);
    }
  }
  try { return await chromium.launch(msedge); } catch { return await chromium.launch(); }
}

// Boot the game page, pass the preloader (it may need clicks), and wait for GameApp.
export async function openPage(browser, port, { timeout = 45000 } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout });
  let ready = false;
  for (let i = 0; i < 30; i++) {
    ready = await page.evaluate(() => {
      try { return !!window.TakeoverNet.test.gameApp(); } catch { return false; }
    }).catch(() => false);
    if (ready) break;
    await page.mouse.click(640, 600).catch(() => {});
    await page.waitForTimeout(1500);
  }
  if (!ready) throw new Error('GameApp never became ready (preloader not passed?)');
  // the game's "update notice" overlay covers the whole page on a fresh save;
  // dismiss it so DOM clicks (lobby panel etc.) are not intercepted
  await page.evaluate(() => { if (window.hideUpdatePopup) window.hideUpdatePopup(); }).catch(() => {});
  return { page, errors };
}

// Activate a net battle and wait for it to come up with AI locked.
export async function startBattle(page, cfg) {
  await page.evaluate(c => window.TakeoverNet.activate(c), cfg);
  await page.waitForFunction(
    () => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true,
    null, { timeout: 45000 },
  );
}
