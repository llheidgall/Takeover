import { chromium } from 'playwright';

// Boot the game page, pass the preloader (it may need clicks), and wait for GameApp.
export async function openPage(browser, port, { timeout = 45000 } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout });
  for (let i = 0; i < 30; i++) {
    const ready = await page.evaluate(() => {
      try { return !!window.TakeoverNet.test.gameApp(); } catch { return false; }
    }).catch(() => false);
    if (ready) return { page, errors };
    await page.mouse.click(640, 600).catch(() => {});
    await page.waitForTimeout(1500);
  }
  throw new Error('GameApp never became ready (preloader not passed?)');
}

// Activate a net battle and wait for it to come up with AI locked.
export async function startBattle(page, cfg) {
  await page.evaluate(c => window.TakeoverNet.activate(c), cfg);
  await page.waitForFunction(
    () => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true,
    null, { timeout: 45000 },
  );
}

export async function launch(port) {
  const browser = await chromium.launch();
  return browser;
}
