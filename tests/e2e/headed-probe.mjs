import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert';

// Final validation: B (horde side) buys with natural gold, moves the squad,
// builds at a build place — all through the wire; both pages must reflect the
// same result and end with equal state hashes.
process.env.TK_EDGE_PROFILE = '0';

const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const { chromium } = await import('playwright');
const browser = await chromium.launchPersistentContext(
  path.join(os.tmpdir(), 'tk-headed-probe'),
  { channel: 'msedge', headless: true, args: ['--disable-web-security'] });

const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);

await pageA.click('#tk-lobby .tk-open-btn');
await pageA.fill('#tk-lobby .tk-name', '甲');
await pageA.click('#tk-lobby .tk-create');
await pageA.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.querySelector('#tk-lobby .tk-code').textContent), null, { timeout: 5000 });
const code = await pageA.evaluate(() => document.querySelector('#tk-lobby .tk-code').textContent);
await pageB.click('#tk-lobby .tk-open-btn');
await pageB.fill('#tk-lobby .tk-name', '乙');
await pageB.fill('#tk-lobby .tk-join-code', code);
await pageB.click('#tk-lobby .tk-join');
await pageB.waitForFunction(() => document.querySelectorAll('#tk-lobby .tk-players li').length === 2, null, { timeout: 5000 });
await pageA.click('#tk-lobby .tk-ready-btn');
await pageB.click('#tk-lobby .tk-ready-btn');
await Promise.all([
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 }),
]);
console.log('battles up, code', code);

await pageB.waitForFunction(() => window.TakeoverNet.level.player().getGold() >= 200, null, { timeout: 180000 });
console.log('B gold ready (200)');

// --- 1) B buys at own node through the wire ---
const buyNode = await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  for (const [id, kn] of TK.keyNodeById) {
    try { if (TK.level.checkPlayerControll(kn.owner)) { TK.test.enqueue({ k: 'buy', unitId: 0, node: id }); return id; } } catch (e) { }
  }
  return null;
});
const squadsOn = (page) => page.evaluate(() => {
  let n = 0; const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) { n++; it.next(); }
  return n;
});
await pageB.waitForFunction(() => {
  let n = 0; const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) { n++; it.next(); }
  return n > 0;
}, null, { timeout: 30000 });
await pageA.waitForFunction(() => {
  let n = 0; const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) { n++; it.next(); }
  return n > 0;
}, null, { timeout: 15000 });
const sqA = await squadsOn(pageA);
console.log('B bought at', buyNode, '| squads on A:', sqA);
assert.ok(sqA > 0, 'buy relayed — squad exists on both pages');

// --- 2) B moves its squad (exact HUD call path) ---
const moveInfo = await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  const pd = TK.descKey(lv.player().description);
  const it = lv.getSquadsIterator();
  while (it.hasNext()) {
    const sq = it.next();
    try {
      if (TK.descKey(sq.getOwner()) !== pd) continue;
      const p = sq.getMainUnit().getPosition();
      const before = { x: Math.round(p.x), y: Math.round(p.y) };
      lv.sendSquadTo(sq, new (window.__TK_GAME.Position)(p.x + 150, p.y + 120));
      return { before, pending: TK.lockstep.pendingLocal.length };
    } catch (e) { }
  }
  return null;
});
console.log('B move:', JSON.stringify(moveInfo));
assert.ok(moveInfo && moveInfo.pending > 0, 'move captured');

const posOn = (page) => page.evaluate(() => {
  // there is exactly one squad in this scenario — return its position
  const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) {
    const sq = it.next();
    try {
      const p = sq.getMainUnit().getPosition();
      return { x: Math.round(p.x), y: Math.round(p.y) };
    } catch (e) { }
  }
  return null;
});
await pageB.waitForTimeout(6000);
const posA = await posOn(pageA);
const posB = await posOn(pageB);
console.log('squad pos after move: A', JSON.stringify(posA), 'B', JSON.stringify(posB));
const movedDist = Math.hypot(posA.x - moveInfo.before.x, posA.y - moveInfo.before.y);
console.log('displacement:', Math.round(movedDist));
assert.ok(movedDist > 50, 'squad actually displaced on both pages');

// --- 3) B builds a Village at a build place through the window manager ---
const buildInfo = await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  const wc = TK.battleScr.m_gameBattle.m_windowController;
  for (const [id, kn] of TK.keyNodeById) {
    const n = lv.m_nodes.getObject(kn.nodeDescription);
    const ps = n && lv.findBuildPlaceByLocationNum ? lv.findBuildPlaceByLocationNum(n.locationNum) : null;
    if (ps && ps.length) {
      const place = ps[0];
      const nodeId = TK.nodeIdOfContent(place);
      const typeBefore = place.getType();
      wc.clickAtNodeContent(place, lv.player());
      if (!wc.m_curWindow) return { err: 'window did not open' };
      wc.buySupplyBuilding(6);      // Village
      return { node: id, nodeId, typeBefore, pending: TK.lockstep.pendingLocal.length };
    }
  }
  return null;
});
console.log('B build:', JSON.stringify(buildInfo));
assert.ok(buildInfo && buildInfo.pending > 0, 'build captured');

const typeOn = (page, nodeId) => page.evaluate(nodeId => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  for (const [id, kn] of TK.keyNodeById) {
    const n = lv.m_nodes.getObject(kn.nodeDescription);
    const ps = n && lv.findBuildPlaceByLocationNum ? lv.findBuildPlaceByLocationNum(n.locationNum) : null;
    if (ps && ps.length) {
      for (const p of ps) {
        if (TK.nodeIdOfContent(p) === nodeId) return p.getType();
      }
    }
  }
  return 'not-found';
}, buildInfo.nodeId);
await pageB.waitForTimeout(5000);
const tA = await typeOn(pageA, buildInfo.nodeId);
const tB = await typeOn(pageB, buildInfo.nodeId);
console.log('build place type after: A=' + tA + ' B=' + tB);

const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
console.log('hashes match:', ha === hb, `(${ha})`);
assert.equal(ha, hb, 'final hashes equal');
await browser.close(); srv.close();
console.log('PASS horde move/build validation');
process.exit(0);
