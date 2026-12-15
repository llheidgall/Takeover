import { startServer } from '../../server/server.js';
import { openPage } from './helpers.mjs';
import assert from 'node:assert';

// Custom-start ("自定义开局") scenario: relayed via activate(), applied
// identically on both pages at battle init — resources, node ownership,
// starting squads — then the lockstep match must stay hash-equal.
process.env.TK_EDGE_PROFILE = '0';
import { fileURLToPath } from 'node:url';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const { chromium } = await import('playwright');
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-web-security'] });
const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);

// editor script must be mounted and expose its API
await pageA.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.editor && window.TakeoverNet.editor.getScenario, null, { timeout: 30000 });
assert.equal(await pageA.evaluate(() => window.TakeoverNet.editor.getScenario()), null, 'no scenario by default');

// --- discovery pass: clean level 0, find a side-1-owned node id ---
await pageA.evaluate(() => {
  window.TakeoverNet.activate({ levelId: 0, team: 0, seed: 42, startInMs: 50 });
});
await pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 });
const discovered = await pageA.evaluate(() => {
  const nodes = window.TakeoverNet.test.getEditorNodes();
  return {
    side0: nodes.find(n => n.side === 0),
    side1: nodes.find(n => n.side === 1),
    baseSquads: (() => { let n = 0; const it = window.TakeoverNet.level.getSquadsIterator(); while (it.hasNext()) { n++; it.next(); } return n; })(),
  };
});
assert.ok(discovered.side0 && discovered.side1, 'both sides own nodes on level 0');

// --- scenario: give side 0 big gold + capture a side-1 node + spawn defenders ---
const scenario = {
  v: 1, levelId: 0,
  gold: [3000, 777], mana: [5, 2],
  nodes: [{ id: discovered.side1.id, owner: 0 }],
  squads: [{ node: discovered.side0.id, owner: 1, unit: 2, n: 2 }],
};
// match-order start (lockstep BEFORE activate) so the battle is born frozen —
// activating first used to leave a few real-time frames of drift per page
for (const [tag, pg, team] of [['A', pageA, 0], ['B', pageB, 1]]) {
  await pg.evaluate((s) => {
    window.TakeoverNet.lockstep.stop();
    window.TakeoverNet.lockstep.start(4242, s.team === 0 ? 'A' : 'B');
    window.TakeoverNet.activate({ levelId: 0, team: s.team, seed: 42, startInMs: 50, scenario: s.sc });
  }, { team, sc: scenario });
}
await Promise.all([
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
]);

// scenario applied identically: node captured, gold/mana set, squads spawned
const check = async (pg, team) => pg.evaluate((s) => {
  const L = window.TakeoverNet.level;
  const side0 = s.team === 1 ? L.m_def.enemyPlayers[0] : L.player();
  const side1 = s.team === 1 ? L.player() : L.m_def.enemyPlayers[0];
  let squads = 0; const it = L.getSquadsIterator(); while (it.hasNext()) { squads++; it.next(); }
  const nodes = window.TakeoverNet.test.getEditorNodes();
  const captured = nodes.find(n => n.id === s.capturedId);
  return {
    gold0: Math.round(side0.getGold()), gold1: Math.round(side1.getGold()),
    mana0: Math.round(side0.getMana()), mana1: Math.round(side1.getMana()),
    squads, capturedSide: captured ? captured.side : null,
  };
}, { team, capturedId: discovered.side1.id });
const resA = await check(pageA, 0);
const resB = await check(pageB, 1);
assert.deepEqual(resA, resB, 'scenario state identical on both pages');
assert.equal(resA.gold0, 3000); assert.equal(resA.gold1, 777);
assert.equal(resA.mana0, 5); assert.equal(resA.mana1, 2);
assert.equal(resA.capturedSide, 0, 'side-1 node captured by side 0');
assert.ok(resA.squads >= discovered.baseSquads + 2, '2 extra squads spawned (' + resA.squads + ' vs base ' + discovered.baseSquads + ')');
console.log('scenario state ok:', JSON.stringify(resA));

// --- lockstep parity with the custom start (deterministic 80-tick pump) ---
for (let b = 0; b < 16; b++) {
  for (const pg of [pageA, pageB]) {
    await pg.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, 5);
  }
  await pageA.waitForTimeout(20);
  await pageB.waitForTimeout(20);
}
const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
const desynced = await pageA.evaluate(() => window.TakeoverNet.lockstep.desynced);
if (ha !== hb) {
  const [pa, pb] = await Promise.all([pageA, pageB].map(pg => pg.evaluate(() => window.TakeoverNet.stateHashParts())));
  console.log('parts A:', JSON.stringify(pa));
  console.log('parts B:', JSON.stringify(pb));
}
assert.equal(ha, hb, 'hash parity with custom start');
assert.ok(!desynced, 'no desync');
console.log('scenario match hash:', ha);
await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
