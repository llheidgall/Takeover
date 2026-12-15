import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// A custom map must survive EVERY node type the editor offers: castle/town/
// camp/mage-tower (buildings), empty (plain graph node), chest, build place
// (mine spot) and ogre sentry — the last two take different parser branches
// (ogre reads marker.get_x()/get_y() directly), so each is checked here.
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);
pageA.on('pageerror', e => console.log('[A PAGEERROR]', String(e).slice(0, 200)));
pageB.on('pageerror', e => console.log('[B PAGEERROR]', String(e).slice(0, 200)));

const mapDef = {
  name: '全节点类型', baseLevel: 19, camp: 0, enemyRace: 3,
  nodes: [
    { id: 10, x: 120, y: 90, type: 'castle', color: 'green' },
    { id: 20, x: 300, y: 80, type: 'town', color: 'green' },
    { id: 30, x: 480, y: 90, type: 'camp', color: 'green' },
    { id: 40, x: 620, y: 130, type: 'tower', color: 'green' },
    { id: 50, x: 140, y: 340, type: 'castle', color: 'red' },
    { id: 60, x: 330, y: 350, type: 'town', color: 'red' },
    { id: 70, x: 500, y: 340, type: 'camp', color: 'red' },
    { id: 80, x: 620, y: 300, type: 'tower', color: 'red' },
    { id: 90, x: 250, y: 200, type: 'chest', color: 'green' },
    { id: 100, x: 380, y: 220, type: 'build', color: 'green' },
    { id: 110, x: 500, y: 200, type: 'build', color: 'red' },
    { id: 120, x: 200, y: 200, type: 'ogre', color: 'green' },
    { id: 130, x: 560, y: 200, type: 'ogre', color: 'red' },
    { id: 140, x: 380, y: 150, type: 'empty', color: 'green' },
    { id: 150, x: 380, y: 280, type: 'empty', color: 'red' },
  ],
  edges: [
    ['010', '020'], ['020', '030'], ['030', '040'], ['010', '050'], ['020', '060'],
    ['030', '070'], ['040', '080'], ['050', '060'], ['060', '070'], ['070', '080'],
    ['020', '140'], ['140', '030'], ['060', '150'], ['150', '070'], ['090', '140'], ['100', '140'], ['110', '150'],
  ],
};

for (const [pg, team] of [[pageA, 0], [pageB, 1]]) {
  await pg.evaluate(s => {
    window.TakeoverNet.lockstep.stop();
    window.TakeoverNet.lockstep.start(999, s.team === 0 ? 'A' : 'B');
    window.TakeoverNet.activate({ levelId: s.id, team: s.team, seed: 42, startInMs: 50, mapDef: s.def, seats: s.seats });
  }, { id: 100, team, def: mapDef, seats: ['p1', 'p2'] });
}
await Promise.all([
  pageA.waitForFunction(() => window.TakeoverNet.ready === true, null, { timeout: 60000 }),
  pageB.waitForFunction(() => window.TakeoverNet.ready === true, null, { timeout: 60000 }),
]);
const info = async (pg) => pg.evaluate(() => {
  const count = (o) => { let n = 0; try { const it = o.getStorageIterator(); while (it.hasNext()) { n++; it.next(); } } catch (e) { } return n; };
  return { nodes: count(window.TakeoverNet.level.getNodes()),
    keyNodes: count(window.TakeoverNet.level.getKeyNodes()),
    roads: count(window.TakeoverNet.level.getRoads()),
    chests: count(window.TakeoverNet.level.getChests()),
    buildPlaces: count(window.TakeoverNet.level.getBuildPlace()) };
});
const a = await info(pageA);
assert.equal(a.nodes, 15, 'all 15 nodes parsed (got ' + a.nodes + ')');
assert.equal(a.keyNodes, 8, '8 building key nodes (got ' + a.keyNodes + ')');
assert.equal(a.roads, 17, '17 roads (got ' + a.roads + ')');
assert.equal(a.chests, 1, '1 chest (got ' + a.chests + ')');
assert.equal(a.buildPlaces, 2, '2 mine spots (got ' + a.buildPlaces + ')');
console.log('all node types parsed:', JSON.stringify(a));

// lockstep parity on this map
for (let b = 0; b < 8; b++) {
  for (const pg of [pageA, pageB]) await pg.evaluate(() => { for (let i = 0; i < 5; i++) window.TakeoverNet.test.step([], []); });
  await pageA.waitForTimeout(15);
}
const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
assert.equal(ha, hb, 'hash parity on the all-types map');
console.log('all-types map hash:', ha);
await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
