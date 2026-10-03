import { startServer } from '../../server/server.js';
import { openPage, startBattle, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await launchBrowser();

const { page: pageA, errors: errorsA } = await openPage(browser, srv.port);
await startBattle(pageA, { levelId: 0, team: 0, seed: 42, startInMs: 100 });

const probeA = await pageA.evaluate(() => ({
  race: window.TakeoverNet.test.playerRaceIdx(),
  enemyRace: window.TakeoverNet.test.enemyRaceIdx(),
  owners: window.TakeoverNet.test.nodeOwners(),
  battleActive: !!window.TakeoverNet.battleScr,
}));
console.log('team0 playerRaceIdx=', probeA.race, 'enemyRaceIdx=', probeA.enemyRace, 'nodes=', probeA.owners.length);

// mirror check on a second page
const { page: pageB, errors: errorsB } = await openPage(browser, srv.port);
await startBattle(pageB, { levelId: 0, team: 1, seed: 42, startInMs: 100 });
const probeB = await pageB.evaluate(() => ({
  race: window.TakeoverNet.test.playerRaceIdx(),
  enemyRace: window.TakeoverNet.test.enemyRaceIdx(),
  owners: window.TakeoverNet.test.nodeOwners(),
}));

assert.ok(probeA.battleActive, 'battle screen active on A');
assert.ok(probeA.owners.length >= 2, `key nodes exist (got ${probeA.owners.length})`);
assert.equal(probeB.race, probeA.enemyRace, 'B plays the enemy race of the level (mirror)');
assert.equal(probeB.enemyRace, probeA.race, 'A race appears as B enemy (mirror)');
// same set of node owners (by race string set) on both clients => identical sim
const ownSet = o => [...new Set(o.map(n => n.owner).filter(Boolean))].sort();
assert.deepEqual(ownSet(probeA.owners), ownSet(probeB.owners), 'node ownership identical across clients');

await pageA.screenshot({ path: '/tmp/bridge-team0.png' });
await pageB.screenshot({ path: '/tmp/bridge-team1.png' });
assert.equal(errorsA.length, 0, `page errors A: ${errorsA.join('; ')}`);
assert.equal(errorsB.length, 0, `page errors B: ${errorsB.join('; ')}`);

await browser.close(); srv.close();
console.log('PASS bridge-init');
