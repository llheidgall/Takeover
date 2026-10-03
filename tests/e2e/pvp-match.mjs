import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// E2E (plan Task 10): full PvP match over the real server — two pages through
// the lobby, ~60s of scripted buys on both sides driven through the real
// TICK/TICK_BATCH relay, periodic state-hash double checks, then forced
// settlement with complementary match_end results and no desync banner.

process.env.TK_EDGE_PROFILE = '0';          // fresh shared profile: identical empty saves

const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page: pageA, errors: errorsA } = await openPage(browser, srv.port);
const { page: pageB, errors: errorsB } = await openPage(browser, srv.port);

// ---- lobby: create / join / ready ----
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
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
]);
console.log('match started, code', code);

// record every match_end event seen on each page (own perspective)
await Promise.all([pageA, pageB].map(p => p.evaluate(() => {
  window.__matchEnds = [];
  window.TakeoverNet.onMatchEnd = (result) => window.__matchEnds.push(result);
})));

// ---- drive the lockstep loop on both pages (rAF is unreliable headless) ----
const startDrive = (p) => p.evaluate(() => {
  clearInterval(window.__drive);
  window.__drive = setInterval(() => window.TakeoverNet.lockstep.onFrame(0.25), 250);
});
await startDrive(pageA);
await startDrive(pageB);

// periodic check: pause ALL driving (test interval + worker driver), pump the
// laggard until both pages sit on the SAME frame, then compare hashes (only
// meaningful at identical frames)
async function syncedCheck(tag) {
  await Promise.all([pageA, pageB].map(p => p.evaluate(() => {
    window.TakeoverNet._pauseDriver = true;
    clearInterval(window.__drive);
  })));
  try {
    for (let i = 0; i < 200; i++) {
      const [fa, fb] = await Promise.all([
        pageA.evaluate(() => window.TakeoverNet.lockstep.frame),
        pageB.evaluate(() => window.TakeoverNet.lockstep.frame),
      ]);
      if (fa === fb) {
        const [ha, hb] = await Promise.all([
          pageA.evaluate(() => window.TakeoverNet.stateHash()),
          pageB.evaluate(() => window.TakeoverNet.stateHash()),
        ]);
        if (ha !== hb) {
          const [pa, pb] = await Promise.all([
            pageA.evaluate(() => window.TakeoverNet.stateHashParts()),
            pageB.evaluate(() => window.TakeoverNet.stateHashParts()),
          ]);
          console.log(`parts A@frame${fa}:`, JSON.stringify(pa));
          console.log(`parts B@frame${fb}:`, JSON.stringify(pb));
        }
        assert.equal(ha, hb, `${tag}: state hash diverged at frame ${fa}`);
        assert.equal(await pageA.evaluate(() => window.TakeoverNet.lockstep.desynced), false);
        assert.equal(await pageB.evaluate(() => window.TakeoverNet.lockstep.desynced), false);
        return fa;
      }
      if (fa > fb) await pageB.evaluate(() => window.TakeoverNet.lockstep.onFrame(0.05));
      else await pageA.evaluate(() => window.TakeoverNet.lockstep.onFrame(0.05));
    }
    throw new Error(`${tag}: frames never converged`);
  } finally {
    await Promise.all([pageA, pageB].map(p => p.evaluate(() => { window.TakeoverNet._pauseDriver = false; })));
  }
}

// ---- scripted battle: a random buy every 5s, alternating sides ----
const DURATION_MS = 60000;
const t0 = Date.now();
let turn = 0;
let hashChecks = 0;
while (Date.now() - t0 < DURATION_MS) {
  await new Promise(r => setTimeout(r, 5000));
  const actorIsA = turn % 2 === 0;
  const actor = actorIsA ? pageA : pageB;
  const sent = await actor.evaluate(() => {
    const TK = window.TakeoverNet;
    if (!TK.level || !TK.lockstep.inMatch) return false;
    const mine = [];
    for (const [id, kn] of TK.keyNodeById) {
      if (TK.descKey(kn.owner) === TK.descKey(TK.level.m_def.player.description)) mine.push(id);
    }
    if (!mine.length) return false;
    const node = mine[Math.floor(Math.random() * mine.length)];
    // NOTE: no local gold cheats here — every state change must go through the
    // relayed command path or the two sims legitimately diverge
    TK.level.buyUnit(window.__TK_GAME.ArmyStat.GUARDS_T1_W, TK.keyNodeById.get(node));  // captured → relayed
    return true;
  });
  turn++;
  // every second turn: converge + direct hash comparison (double insurance)
  if (turn % 2 === 0) {
    const frame = await syncedCheck(`t+${Math.round((Date.now() - t0) / 1000)}s`);
    hashChecks++;
    console.log(`t+${Math.round((Date.now() - t0) / 1000)}s buy(A=${actorIsA}): ${sent ? 'sent' : 'skipped'}, synced at frame ${frame}, checks=${hashChecks}`);
  }
  await Promise.all([startDrive(pageA), startDrive(pageB)]);
}
console.log('battle phase done, hash checks:', hashChecks);
assert.ok(hashChecks >= 4, 'enough periodic hash comparisons ran');

// ---- forced settlement: A wins, B loses ----
await pageA.evaluate(() => { clearInterval(window.__drive); window.TakeoverNet.test.finish(true); });
await pageB.evaluate(() => { clearInterval(window.__drive); window.TakeoverNet.test.finish(false); });
await pageA.waitForFunction(() => (window.__matchEnds || []).length > 0, null, { timeout: 10000 });
await pageB.waitForFunction(() => (window.__matchEnds || []).length > 0, null, { timeout: 10000 });
const endsA = await pageA.evaluate(() => window.__matchEnds);
const endsB = await pageB.evaluate(() => window.__matchEnds);
console.log('match_end events A:', JSON.stringify(endsA), 'B:', JSON.stringify(endsB));
assert.ok(endsA.length > 0 && endsA.every(r => r === 'win'), 'A settled as winner');
assert.ok(endsB.length > 0 && endsB.every(r => r === 'lose'), 'B settled as loser');

// no desync banner appeared on either page
const banner = await Promise.all([pageA, pageB].map(p =>
  p.evaluate(() => { const el = document.getElementById('tk-desync'); return !!el && el.style.display !== 'none'; })));
assert.equal(banner[0], false, 'no desync banner on A');
assert.equal(banner[1], false, 'no desync banner on B');

assert.equal(errorsA.length, 0, `page errors A: ${errorsA.join('; ')}`);
assert.equal(errorsB.length, 0, `page errors B: ${errorsB.join('; ')}`);

await browser.close(); srv.close();
console.log('PASS pvp-match');
process.exit(0);
