import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// Custom map ("自定义地图"): a synthetic node/edge graph over an existing
// level's terrain (levelId 100+). Two pages activate the same mapDef, the
// parser hook builds the battle from synthetic markers, and a lockstep match
// must stay hash-identical.
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);

const mapDef = {
  name: 'E2E测试图', baseLevel: 19, camp: 0, enemyRace: 3,
  nodes: [
    { id: 10, x: 160, y: 110, type: 'castle', color: 'green' },
    { id: 20, x: 480, y: 110, type: 'town', color: 'green' },
    { id: 30, x: 210, y: 330, type: 'town', color: 'red' },
    { id: 40, x: 540, y: 330, type: 'castle', color: 'red' },
    { id: 50, x: 360, y: 220, type: 'empty', color: 'red' },
  ],
  edges: [['010', '020'], ['010', '030'], ['020', '040'], ['030', '040'], ['020', '050'], ['050', '040']],
};

// registry + list integration
const id = await pageA.evaluate(d => window.TakeoverNet.test.registerCustomMap(d), mapDef);
assert.ok(id >= 100, 'custom id assigned (got ' + id + ')');
const list = await pageA.evaluate(() => window.TakeoverNet.test.getLevelList().filter(l => l.id >= 100));
assert.equal(list.length, 1, 'custom map appears in the level list');
const sides = await pageA.evaluate(i => window.TakeoverNet.test.getLevelSides(i), id);
assert.equal(sides[0].name, '瑞瓦迪斯帝国', 'side0 = camp race');
assert.equal(sides[1].name, '卡瑞米森部落', 'side1 = enemy race');

// proper match-order start: lockstep first, then activate (guest carries the
// same mapDef, exactly like the LEVEL/GAME_START relay)
await pageA.evaluate(() => { window.TakeoverNet.lockstep.stop(); window.TakeoverNet.lockstep.start(1234, 'A'); });
await pageB.evaluate(() => { window.TakeoverNet.lockstep.stop(); window.TakeoverNet.lockstep.start(1234, 'B'); });
await pageA.evaluate(s => window.TakeoverNet.activate({ levelId: s.id, team: 0, seed: 42, startInMs: 50, mapDef: s.def }), { id, def: mapDef });
await pageB.evaluate(s => window.TakeoverNet.activate({ levelId: s.id, team: 1, seed: 42, startInMs: 50, mapDef: s.def }), { id, def: mapDef });
await Promise.all([
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
]);
console.log('custom map battle up');

// structure: 5 nodes, 2 per side + 1 empty (no owner)
for (const pg of [pageA, pageB]) {
  const info = await pg.evaluate(() => {
    const nodes = window.TakeoverNet.test.getEditorNodes();
    const sides = { 0: 0, 1: 0, ['-1']: 0 };
    nodes.forEach(n => { const k = n.side === -1 ? '-1' : String(n.side); sides[k] = (sides[k] || 0) + 1; });
    let roads = 0;
    try { roads = window.TakeoverNet.level.getRoads ? (() => { let n = 0; const it = window.TakeoverNet.level.getRoads().getStorageIterator(); while (it.hasNext()) { n++; it.next(); } return n; })() : -1; } catch (e) { }
    return { total: nodes.length, sides, roads };
  });
  assert.equal(info.total, 4, '4 key nodes parsed (castles+towns; the empty node is a plain graph node)');
  assert.equal(info.sides['0'], 2, '2 player-side nodes');
  assert.equal(info.sides['1'], 2, '2 enemy-side nodes');
  assert.ok(info.roads >= 6, 'all 6 edges parsed as roads (got ' + info.roads + ')');
  console.log('map structure ok:', JSON.stringify(info));
}

// lockstep parity: pump 80 ticks on both pages, compare hashes
for (let b = 0; b < 16; b++) {
  for (const pg of [pageA, pageB]) {
    await pg.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, 5);
  }
  await pageA.waitForTimeout(20);
  await pageB.waitForTimeout(20);
}
const ha = await pageA.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
const hb = await pageB.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
assert.equal(ha.f, hb.f, 'frames aligned');
assert.equal(ha.h, hb.h, 'hash parity on the custom map');
console.log('custom map match hash:', ha.h, '@frame', ha.f);
await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
