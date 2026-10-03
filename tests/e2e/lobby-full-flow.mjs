import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// E2E (plan Task 9): real server + two pages drive the lobby UI end to end:
// open panel → create room (code shown) → guest joins by code → host selects
// level → both ready → match starts in both pages with mirrored races →
// a captured command on A reaches B through TICK relay → no page errors.

process.env.TK_EDGE_PROFILE = '0';          // fresh shared profile: identical empty saves

const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page: pageA, errors: errorsA } = await openPage(browser, srv.port);
const { page: pageB, errors: errorsB } = await openPage(browser, srv.port);

// 1) host: open panel, name, create room → code displayed
await pageA.click('#tk-lobby .tk-open-btn');
await pageA.fill('#tk-lobby .tk-name', '甲');
await pageA.click('#tk-lobby .tk-create');
await pageA.waitForFunction(() => {
  const el = document.querySelector('#tk-lobby .tk-code');
  return el && /^[A-Z0-9]{4}$/.test(el.textContent);
}, null, { timeout: 5000 });
const code = await pageA.evaluate(() => document.querySelector('#tk-lobby .tk-code').textContent);
console.log('room code:', code);

// 2) guest joins by code; both lobbies show two players
await pageB.click('#tk-lobby .tk-open-btn');
await pageB.fill('#tk-lobby .tk-name', '乙');
await pageB.fill('#tk-lobby .tk-join-code', code);
await pageB.click('#tk-lobby .tk-join');
await pageB.waitForFunction(() => document.querySelectorAll('#tk-lobby .tk-players li').length === 2, null, { timeout: 5000 });
await pageA.waitForFunction(() => document.querySelectorAll('#tk-lobby .tk-players li').length === 2, null, { timeout: 5000 });

// 3) host selects level 2 → guest's select syncs
await pageA.selectOption('#tk-lobby .tk-level', '2');
await pageB.waitForFunction(() => document.querySelector('#tk-lobby .tk-level').value === '2', null, { timeout: 5000 });

// 4) both ready → match_start → both battles come up with AI locked
await pageA.click('#tk-lobby .tk-ready-btn');
await pageB.click('#tk-lobby .tk-ready-btn');
await Promise.all([
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
]);

// 5) mirror: B plays the enemy race of the level, ownership sets identical
const probeA = await pageA.evaluate(() => ({
  race: window.TakeoverNet.test.playerRaceIdx(),
  enemyRace: window.TakeoverNet.test.enemyRaceIdx(),
  owners: window.TakeoverNet.test.nodeOwners().map(n => n.owner).filter(Boolean).sort(),
}));
const probeB = await pageB.evaluate(() => ({
  race: window.TakeoverNet.test.playerRaceIdx(),
  enemyRace: window.TakeoverNet.test.enemyRaceIdx(),
  owners: window.TakeoverNet.test.nodeOwners().map(n => n.owner).filter(Boolean).sort(),
}));
assert.equal(probeB.race, probeA.enemyRace, 'B plays the enemy race (mirror)');
assert.equal(probeB.enemyRace, probeA.race, 'A race appears as B enemy (mirror)');
assert.deepEqual(probeA.owners, probeB.owners, 'identical node ownership');
console.log('mirror ok: races', probeA.race, 'vs', probeB.race, ', nodes', probeA.owners.length);

// 6) A buys a unit through the wire path (enqueue → TICK → TICK_BATCH → apply)
const squadsOn = (page) => page.evaluate(() => {
  let n = 0; const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) { n++; it.next(); }
  return n;
});
const beforeA = await squadsOn(pageA);
const beforeB = await squadsOn(pageB);
await pageA.evaluate(() => {
  const TK = window.TakeoverNet;
  for (const [id, kn] of TK.keyNodeById) {
    if (TK.descKey(kn.owner) === TK.descKey(TK.level.m_def.player.description)) {
      TK.test.enqueue({ k: 'buy', unitId: 0, node: id });   // as if the HUD bought it
      break;
    }
  }
});
// drive one frame on both pages: A sends its TICK (with the buy), B sends an empty TICK
await pageA.evaluate(() => window.TakeoverNet.lockstep.onFrame(0.05));
await pageB.evaluate(() => window.TakeoverNet.lockstep.onFrame(0.05));
// server echoes TICK_BATCH to both → drive again to execute the frame
await pageA.evaluate(() => window.TakeoverNet.lockstep.onFrame(0.05));
await pageB.evaluate(() => window.TakeoverNet.lockstep.onFrame(0.05));
await pageB.waitForFunction(n => {
  let c = 0; const it = window.TakeoverNet.level.getSquadsIterator();
  while (it.hasNext()) { c++; it.next(); }
  return c > n;
}, beforeB, { timeout: 10000 }).catch(() => {});
const afterB = await squadsOn(pageB);
const afterA = await squadsOn(pageA);
console.log('squads on A:', beforeA, '->', afterA, '| on B:', beforeB, '->', afterB);
assert.ok(afterB > beforeB, 'buy command from A spawned a squad on B via relay');
assert.ok(afterA > beforeA, 'buy command also spawned the squad on A via relay');
assert.equal(await pageA.evaluate(() => window.TakeoverNet.lockstep.desynced), false);
assert.equal(await pageB.evaluate(() => window.TakeoverNet.lockstep.desynced), false);

// 7) no page errors anywhere
assert.equal(errorsA.length, 0, `page errors A: ${errorsA.join('; ')}`);
assert.equal(errorsB.length, 0, `page errors B: ${errorsB.join('; ')}`);

await browser.close(); srv.close();
console.log('PASS lobby-full-flow');
process.exit(0);
