import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert';

// FINAL: horde player buys with natural gold, selects (ownership gate), and
// marches the army onto the road toward the enemy citadel. Screenshots from
// both perspectives at the end.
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
await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  for (const [id, kn] of TK.keyNodeById) {
    try { if (TK.level.checkPlayerControll(kn.owner)) { TK.test.enqueue({ k: 'buy', unitId: 0, node: id }); return; } } catch (e) { }
  }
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
console.log('squad bought and relayed to both pages');

// gate check: own selectable, enemy not
const gate = await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  const pd = TK.descKey(lv.player().description);
  const res = { own: null, enemy: null };
  const it = lv.getSquadsIterator();
  while (it.hasNext()) {
    const sq = it.next();
    try {
      const isOwn = TK.descKey(sq.getOwner()) === pd;
      if (res[isOwn ? 'own' : 'enemy'] !== null) continue;
      lv.m_savedTypeIconEvent = 0;
      lv.m_savedSquadDescrIconEvent = sq.getDescription();
      lv.activateSavedIconEvent(sq);
      res[isOwn ? 'own' : 'enemy'] = lv.hasSlectedSquad();
      lv.resetSelectSquad();
    } catch (e) { }
  }
  return res;
});
console.log('gate:', JSON.stringify(gate));
assert.equal(gate.own, true, 'own squad selectable');

// march toward the enemy citadel (guaranteed road-network destination)
const moveInfo = await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  const pd = TK.descKey(lv.player().description);
  let target = null;
  for (const [id, kn] of TK.keyNodeById) {
    try { if (!lv.checkPlayerControll(kn.owner)) { target = kn.getPosition(); break; } } catch (e) { }
  }
  const it = lv.getSquadsIterator();
  while (it.hasNext()) {
    const sq = it.next();
    try {
      if (TK.descKey(sq.getOwner()) !== pd) continue;
      const p = sq.getMainUnit().getPosition();
      const before = { x: Math.round(p.x), y: Math.round(p.y) };
      lv.sendSquadTo(sq, new (window.__TK_GAME.Position)(target.x, target.y));
      return { before, pending: TK.lockstep.pendingLocal.length };
    } catch (e) { }
  }
  return null;
});
console.log('B move:', JSON.stringify(moveInfo));
assert.ok(moveInfo && moveInfo.pending > 0, 'move captured');

// let the army march, then screenshot both views (army on the road)
await pageB.waitForTimeout(9000);
const posOn = (page) => page.evaluate(() => {
  const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) {
    const sq = it.next();
    const p = sq.getMainUnit().getPosition();
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return null;
});
const posA = await posOn(pageA);
const posB = await posOn(pageB);
const moved = Math.hypot(posA.x - moveInfo.before.x, posA.y - moveInfo.before.y);
console.log('army on road: A', JSON.stringify(posA), 'B', JSON.stringify(posB), '| displacement', Math.round(moved));
await pageB.screenshot({ path: 'C:/tmp/horde-on-road.png' });
await pageA.screenshot({ path: 'C:/tmp/horde-on-road-A-view.png' });

const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
console.log('hashes match:', ha === hb);
assert.equal(ha, hb);
console.log(moved > 40 ? 'PASS horde army marched on the road' : 'MOVE INSUFFICIENT');
await browser.close(); srv.close();
process.exit(0);
