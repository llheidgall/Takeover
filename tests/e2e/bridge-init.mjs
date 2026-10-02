import { startServer } from '../../server/server.js';
import { launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await launchBrowser();

async function openPage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout: 30000 });
  // wait for the game app to be fully booted (preloader may need a click)
  for (let i = 0; i < 30; i++) {
    const ready = await page.evaluate(() => {
      try { return !!(window.TakeoverNet.test.gameApp && window.TakeoverNet.test.gameApp()); } catch { return false; }
    }).catch(() => false);
    if (ready) return { page, errors };
    await page.mouse.click(640, 600).catch(() => {});
    await page.waitForTimeout(1500);
  }
  throw new Error('GameApp never became ready (preloader not passed?)');
}

// expose a safe GameApp accessor for tests: activate() itself drives GameApp, we only
// need the app booted; detected via the gameApp test hook after boot.
const { page: pageA, errors: errorsA } = await openPage();
await pageA.evaluate(() => window.TakeoverNet.activate({ levelId: 0, team: 0, seed: 42, startInMs: 100 }));
await pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 45000 });

const probeA = await pageA.evaluate(() => ({
  race: window.TakeoverNet.test.playerRaceIdx(),
  enemyRace: window.TakeoverNet.test.enemyRaceIdx(),
  owners: window.TakeoverNet.test.nodeOwners(),
  battleActive: !!window.TakeoverNet.battleScr,
}));
console.log('team0 playerRaceIdx=', probeA.race, 'enemyRaceIdx=', probeA.enemyRace, 'nodes=', probeA.owners.length);

// mirror check on a second page
const { page: pageB, errors: errorsB } = await openPage();
await pageB.evaluate(() => window.TakeoverNet.activate({ levelId: 0, team: 1, seed: 42, startInMs: 100 }));
await pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 45000 });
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
