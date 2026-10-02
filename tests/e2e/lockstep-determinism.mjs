import { startServer } from '../../server/server.js';
import { openPage, startBattle, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// E2E: lockstep determinism + desync detection (plan Task 8).
// Two pages run mirrored battles (team 0 / team 1) with the same seed; their
// state hashes must stay identical. lockstep.start() runs BEFORE activate() so
// no real-time frames advance before lockstep takes over, and a fresh browser
// profile keeps both pages' game saves identical.

process.env.TK_EDGE_PROFILE = '0';          // clean msedge, ephemeral profile shared by both pages

const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });

// --- 1) same seed + actions → same state hash ---
{
  const browser = await launchBrowser();
  const { page: p1 } = await openPage(browser, srv.port);
  const { page: p2 } = await openPage(browser, srv.port);

  // start lockstep before the battle exists: seeded rng during init, zero
  // real-time frames before the lockstep driver takes over
  await p1.evaluate(() => window.TakeoverNet.lockstep.start(99, 'A'));
  await p2.evaluate(() => window.TakeoverNet.lockstep.start(99, 'B'));
  await Promise.all([
    startBattle(p1, { levelId: 0, team: 0, seed: 99, startInMs: 50 }),
    startBattle(p2, { levelId: 0, team: 1, seed: 99, startInMs: 50 }),
  ]);

  const buyCmd = { k: 'buy', unit: 'GUARDS_T1_W', node: await p1.evaluate(() => {
    const TK = window.TakeoverNet;
    for (const [id, kn] of TK.keyNodeById) {
      if (TK.descKey(kn.owner) === TK.descKey(TK.level.m_def.player.description)) return id;
    }
    return null;
  }) };
  assert.ok(buyCmd.node, 'player owns a node to buy at');

  // feed the same command into both sims so they execute identical inputs
  await p1.evaluate(c => window.TakeoverNet.test.step([c], []), buyCmd);
  await p2.evaluate(c => window.TakeoverNet.test.step([], [c]), buyCmd);
  for (let i = 0; i < 5; i++) {
    await p1.evaluate(() => window.TakeoverNet.test.step([], []));
    await p2.evaluate(() => window.TakeoverNet.test.step([], []));
  }

  const [h1, h2] = await Promise.all([
    p1.evaluate(() => window.TakeoverNet.stateHash()),
    p2.evaluate(() => window.TakeoverNet.stateHash()),
  ]);
  if (h1 !== h2) {
    // dump the labeled digest parts to locate the first diverging subsystem
    const [pa, pb] = await Promise.all([
      p1.evaluate(() => window.TakeoverNet.stateHashParts()),
      p2.evaluate(() => window.TakeoverNet.stateHashParts()),
    ]);
    console.log('parts A:', JSON.stringify(pa, null, 1));
    console.log('parts B:', JSON.stringify(pb, null, 1));
  }
  assert.equal(h1, h2, 'state hashes must match under lockstep');
  assert.equal(await p1.evaluate(() => window.TakeoverNet.lockstep.desynced), false);
  assert.equal(await p2.evaluate(() => window.TakeoverNet.lockstep.desynced), false);
  console.log('determinism: hashes match (' + h1 + ')');

  await browser.close();
}

// --- 2) detects desync on hash mismatch ---
{
  const browser = await launchBrowser();
  const { page } = await openPage(browser, srv.port);
  await startBattle(page, { levelId: 0, team: 0, seed: 42, startInMs: 50 });

  const desynced = await page.evaluate(() => {
    const L = window.TakeoverNet.lockstep;
    L.start(42, 'A');
    L.hashes.set(80, 'aabbcc');
    L.onRemoteHash(80, 'ddeeff');
    return L.desynced;
  });
  assert.equal(desynced, true, 'must flag desync on hash mismatch');
  console.log('desync detection: ok');

  await browser.close();
}

srv.close();
console.log('PASS lockstep-determinism');
process.exit(0);
