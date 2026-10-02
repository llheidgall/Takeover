import { startServer } from '../../server/server.js';
import { launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.TakeoverNet, null, { timeout: 30000 });

// bridge must stay silent without activation: no level, not active, game alive
await page.waitForTimeout(12000);
const state = await page.evaluate(() => ({
  active: window.TakeoverNet.active,
  level: !!window.TakeoverNet.level,
  canvases: document.querySelectorAll('canvas').length,
}));
assert.equal(state.active, false, 'bridge not active');
assert.equal(state.level, false, 'no battle level created');
assert.ok(state.canvases > 0, 'game canvas alive');
assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);

await page.screenshot({ path: '/tmp/regression-title.png' });
await browser.close(); srv.close();
console.log('PASS regression-singleplayer');
