import { startServer } from '../../server/server.js';
import assert from 'node:assert';
import { openPage, startBattle } from './helpers.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await (await import('playwright')).chromium.launch();
const { page, errors } = await openPage(browser, srv.port);
await page.waitForFunction(() => window.TKCmd, null, { timeout: 10000 });
await startBattle(page, { levelId: 0, team: 0, seed: 42, startInMs: 100 });

// battle context: squads count, own nodes, captured commands
const ctx = await page.evaluate(() => {
  const TK = window.TakeoverNet;
  const captured = [];
  TK.hooks.onCommand = c => captured.push(c);
  window.__captured = captured;
  const myNodes = [];
  for (const [id, kn] of TK.keyNodeById) {
    if (TK.descKey(kn.owner) === TK.descKey(TK.level.m_def.player.description)) myNodes.push(id);
  }
  const squads = () => { let n = 0; const it = TK.level.getSquadsIterator(); while (it.hasNext()) { n++; it.next(); } return n; };
  TK.level.player().addGold(5000);           // top up so buys are not economy-gated in this test
  return { myNodes, squadsBefore: squads(), armyNames: Object.keys(window.__TK_GAME.ArmyStat).filter(k => k.endsWith('_W')).slice(0, 3) };
});
console.log('myNodes=', ctx.myNodes, 'army(W)=', ctx.armyNames, 'squadsBefore=', ctx.squadsBefore);
assert.ok(ctx.myNodes.length >= 1, 'player owns at least one node');

// 1) REMOTE INJECTION pipeline: applyCommand buy at own node (buy pays via node owner)
await page.evaluate(id => window.TakeoverNet.applyCommand({ k: 'buy', unit: 'GUARDS_T1_W', node: id }), ctx.myNodes[0]);
await page.waitForTimeout(500);
let squadsAfter = await page.evaluate(() => {
  let n = 0; const it = window.TakeoverNet.level.getSquadsIterator(); while (it.hasNext()) { n++; it.next(); } return n;
});
assert.ok(squadsAfter > ctx.squadsBefore, `squad spawned via remote injection (${ctx.squadsBefore} -> ${squadsAfter})`);
assert.equal((await page.evaluate(() => window.__captured.length)), 0, 'remote injection is NOT re-captured');

// 2) LOCAL CAPTURE pipeline: direct call through wrapped prototype (what the HUD does)
await page.evaluate(id => {
  const TK = window.TakeoverNet;
  const kn = TK.keyNodeById.get(id);
  TK.level.buyUnit(window.__TK_GAME.ArmyStat.GUARDS_T1_W, kn);
}, ctx.myNodes[0]);
await page.evaluate(() => window.TakeoverNet.level.player().castUltimateSpell === undefined); // noop guard
const captured = await page.evaluate(() => window.__captured.slice());
assert.equal(captured.length, 1, `local buy captured once: ${JSON.stringify(captured)}`);
assert.equal(captured[0].k, 'buy');
assert.equal(captured[0].unit, 'GUARDS_T1_W');
assert.equal(captured[0].node, ctx.myNodes[0]);

// 3) ULT capture: castUltimateSpell(player) through the wrapped prototype
await page.evaluate(() => {
  const TK = window.TakeoverNet;
  TK.level.m_def.player.addMana(500);
  TK.level.castUltimateSpell(TK.level.m_def.player);
});
const captured2 = await page.evaluate(() => window.__captured.slice());
assert.ok(captured2.some(c => c.k === 'ult'), `ult captured: ${JSON.stringify(captured2)}`);

assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
await page.screenshot({ path: '/tmp/command-inject.png' });
await browser.close(); srv.close();
console.log('PASS command-inject');
