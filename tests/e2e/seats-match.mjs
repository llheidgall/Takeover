import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// Seat assignment (席位): roster factions mapped to 玩家1/玩家2/电脑. A CPU
// seat must be played by the engine's strategic AI — deterministically on
// both pages (roster-order iteration) — and seat swaps must mirror cleanly.
const TICKS = 160, BURST = 8;
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);

// 3-faction custom map: green (camp 0 → Westaria) vs purple (Empire) vs red (Khaganate)
const mapDef = {
  name: '三方混战', baseLevel: 19, camp: 0, enemyRace: 1,
  nodes: [
    { id: 10, x: 150, y: 100, type: 'castle', color: 'green' },
    { id: 20, x: 560, y: 110, type: 'town', color: 'green' },
    { id: 30, x: 170, y: 330, type: 'town', color: 'purple' },
    { id: 40, x: 550, y: 340, type: 'castle', color: 'purple' },
    { id: 60, x: 360, y: 90, type: 'town', color: 'red' },
    { id: 70, x: 360, y: 350, type: 'castle', color: 'red' },
  ],
  edges: [['010', '020'], ['010', '030'], ['020', '060'], ['030', '070'], ['060', '070'],
          ['020', '040'], ['030', '040'], ['040', '070'], ['010', '060']],
};
const roster = await pageA.evaluate(d => {
  const id = window.TakeoverNet.test.registerCustomMap(d);
  const seats = window.TakeoverNet.test.getLevelSeats(id);
  return { id, roster: seats, defRoster: window.TakeoverNet.test.getCustomMapDef(id).roster };
}, mapDef);
console.log('roster:', JSON.stringify(roster));
assert.equal(roster.defRoster.length, 3, '3 factions in the roster');
assert.equal(roster.roster.length, 3, 'seat list has 3 rows');

async function runMatch(seats, tag) {
  for (const [pg, team] of [[pageA, 0], [pageB, 1]]) {
    await pg.evaluate(s => {
      window.TakeoverNet.lockstep.stop();
      window.TakeoverNet.lockstep.start(777, s.team === 0 ? 'A' : 'B');
    }, { team });
    await pg.evaluate(s => window.TakeoverNet.activate({ levelId: s.id, team: s.team, seed: 42, startInMs: 50, mapDef: s.def, seats: s.seats }),
      { id: roster.id, team, def: mapDef, seats });
  }
  await Promise.all([
    pageA.waitForFunction(() => window.TakeoverNet.ready === true, null, { timeout: 60000 }),
    pageB.waitForFunction(() => window.TakeoverNet.ready === true, null, { timeout: 60000 }),
  ]);
  await pageA.waitForTimeout(2000);
  await pageB.waitForTimeout(500);
  for (let b = 0; b < TICKS / BURST; b++) {
    for (const pg of [pageA, pageB]) {
      await pg.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, BURST);
    }
    await pageA.waitForTimeout(15);
    await pageB.waitForTimeout(15);
  }
  const ha = await pageA.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
  const hb = await pageB.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
  assert.equal(ha.f, hb.f, `${tag}: frames aligned`);
  assert.equal(ha.h, hb.h, `${tag}: hash parity with CPU seat (A=${ha.h} B=${hb.h})`);
  const cpu = await pageA.evaluate(() => {
    const r = window.TakeoverNet.levelRoster || [];
    const c = r[2];
    let squads = 0;
    try { const it = window.TakeoverNet.level.getSquadsIterator(); while (it.hasNext()) { const s = it.next(); if (s.getOwner() === c.description) squads++; } } catch (e) { }
    return { gold: Math.round(c.getGold()), nodes: c.getKeyNodes().length, squads };
  });
  const cpuB = await pageB.evaluate(() => Math.round((window.TakeoverNet.levelRoster || [])[2].getGold()));
  assert.equal(cpu.gold, cpuB, `${tag}: CPU combatant state identical`);
  assert.ok(cpu.gold > 0 || cpu.squads > 0, `${tag}: CPU faction is ACTIVE (gold=${cpu.gold} squads=${cpu.squads})`);
  console.log(`${tag}: hash ${ha.h} @frame ${ha.f}, cpu(gold=${cpu.gold} nodes=${cpu.nodes} squads=${cpu.squads})`);
}

await runMatch(['p1', 'p2', 'cpu'], 'default seats');
await runMatch(['p2', 'p1', 'cpu'], 'swapped seats');

await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
