import { startServer } from '../../server/server.js';
import { openPage } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert';

// UI smoke for the scenario editor: mount, preview, node table, draft state.
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const { chromium } = await import('playwright');
const browser = await chromium.launchPersistentContext(
  path.join(os.tmpdir(), 'tk-ed-smoke-' + Date.now()),
  { channel: 'msedge', headless: true, args: ['--disable-web-security'] });
const { page } = await openPage(browser, srv.port);

// 1) editor button mounted in the lobby panel; clicking opens the overlay
await page.waitForFunction(() => !!document.querySelector('#tk-lobby .tk-ed-open-btn'), null, { timeout: 15000 });
await page.click('#tk-lobby .tk-open-btn');      // open the lobby panel first
await page.click('#tk-lobby .tk-ed-open-btn');
await page.waitForSelector('#tk-editor.tk-ed-open', { timeout: 5000 });

// 2) level select filled with all 30 levels; preview auto-loads the node table
const optCount = await page.evaluate(() => document.querySelectorAll('#tk-editor .tk-sc-level option').length);
assert.equal(optCount, 30, '30 levels in editor select, got ' + optCount);
await page.waitForFunction(() => document.querySelectorAll('#tk-editor .tk-sc-nrow').length > 0, null, { timeout: 60000 });
const nodeRows = await page.evaluate(() => document.querySelectorAll('#tk-editor .tk-sc-nrow').length);
console.log('editor preview ready, nodes:', nodeRows);

// 3) enable the scenario -> public API returns a draft pinned to the level
await page.check('.tk-sc-en');
const sc = await page.evaluate(() => window.TakeoverNet.editor.getScenario());
assert.ok(sc && Number.isInteger(sc.levelId), 'getScenario returns draft after enabling');
assert.deepEqual(sc.nodes, [], 'fresh draft has no overrides');

// 4) set gold for side 0 -> draft + relay hook fire without error
await page.fill('.tk-sc-g0', '2500');
await page.dispatchEvent('.tk-sc-g0', 'change');
const sc2 = await page.evaluate(() => window.TakeoverNet.editor.getScenario());
assert.equal(sc2.gold[0], 2500, 'gold override captured in draft');

// 5) node override select -> draft.nodes gains an entry
await page.selectOption('#tk-editor .tk-sc-nrow:first-child .tk-sc-nsel', '0');
await page.waitForFunction(() => (window.TakeoverNet.editor.getScenario() || { nodes: [] }).nodes.length > 0, null, { timeout: 20000 });
const sc3 = await page.evaluate(() => window.TakeoverNet.editor.getScenario());
assert.equal(sc3.nodes.length, 1, 'node override recorded');
console.log('editor draft ok:', JSON.stringify(sc3));

// 6) squad row: add + fill
await page.click('.tk-sc-addsq');
await page.waitForFunction(() => document.querySelectorAll('#tk-editor .tk-sc-qrow').length === 1, null, { timeout: 5000 });
const sq = await page.evaluate(() => window.TakeoverNet.editor.getScenario().squads);
assert.equal(sq.length, 1, 'squad row added to draft');

await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
