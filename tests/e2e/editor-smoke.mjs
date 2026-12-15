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

// 2) level select filled with all 40 levels (4 campaigns x 10); preview auto-loads the node table
const optCount = await page.evaluate(() => document.querySelectorAll('#tk-editor .tk-sc-level option').length);
assert.equal(optCount, 40, '40 levels in editor select, got ' + optCount);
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

// ---- custom map tab: place nodes on the canvas, save, list integration ----
await page.click('.tk-tab-map');
await page.waitForSelector('.tk-pane-map:not([style*="display: none"])', { timeout: 5000 });
const cv = page.locator('#tk-editor .tk-mp-canvas');
// the canvas is drawn in its own 720x440 space but laid out at whatever CSS
// size the pane gives it, so every click must go through the same
// canvas->page mapping (mixing locator positions with canvas coords misses
// the 16px node hit box and silently produces no nodes/edges)
const boxes = await cv.boundingBox();
const pt = (x, y) => ({ x: Math.round(boxes.x + x * (boxes.width / 720)), y: Math.round(boxes.y + y * (boxes.height / 440)) });
const clickAt = async (x, y) => { const p = pt(x, y); await page.mouse.click(p.x, p.y); };
// set node type to castle, place two castles + connect
await page.selectOption('.tk-mp-type', 'castle');
await page.selectOption('.tk-mp-color', 'green');
await clickAt(140, 90);
await page.selectOption('.tk-mp-color', 'red');
await clickAt(560, 330);
// towns between them
await page.selectOption('.tk-mp-type', 'town');
await clickAt(350, 120);
await clickAt(350, 320);
// edge mode: connect node1-node3 and node2-node4
await page.click('.tk-mp-t-edge');
await clickAt(140, 90);
await clickAt(350, 320);
await clickAt(350, 120);
await clickAt(560, 330);
const draft = await page.evaluate(() => ({
  nodes: (window.TakeoverNet.test.getLevelList().filter(l => l.id >= 100)).length,
}));
void draft;
// save -> appears in the level list
await page.click('.tk-mp-save');
await page.waitForFunction(() => window.TakeoverNet.test.getLevelList().some(l => l.id >= 100), null, { timeout: 10000 });
const saved = await page.evaluate(() => {
  const all = JSON.parse(localStorage.getItem('tk-custom-maps') || '{}');
  const id = Object.keys(all)[0];
  return { id: +id, nodes: all[id].nodes.length, edges: all[id].edges.length };
});
assert.equal(saved.nodes, 4, '4 nodes saved (got ' + saved.nodes + ')');
assert.ok(saved.edges >= 2, 'edges saved (got ' + saved.edges + ')');
assert.ok(saved.id >= 100, 'saved with id 100+');
console.log('map editor draft saved:', JSON.stringify(saved));

await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
