import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';

// Per-level multiplayer validation: for EVERY campaign level, activate on two
// pages (team 0 / team 1), then advance both sims EXACTLY TICKS lockstep
// frames with the deterministic step pump and compare state hashes.
//
// Order matters and mirrors the real lobby: lockstep.start() happens BEFORE
// activate(), so the battle is born frozen (dt=0 rAF pump) — starting it after
// the battle is ready used to leave a few real-time frames of drift between
// the pages. Ticks are pumped in small bursts so the rAF pump can service hud
// controllers in between (back-to-back sim ticks NPE in hud code).
const TICKS = 80, BURST = 5;
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);

const levels = await pageA.evaluate(() => window.TakeoverNet.test.getLevelList());
console.log('level list:', JSON.stringify(levels));

const results = [];
for (const lv of levels) {
  const seed = 1000 + lv.id * 7;
  const errorsA = [], errorsB = [];
  const onErrA = e => errorsA.push(String(e).slice(0, 120));
  const onErrB = e => errorsB.push(String(e).slice(0, 120));
  pageA.on('pageerror', onErrA);
  pageB.on('pageerror', onErrB);
  let ok = false, note = '';
  try {
    // match-style order: lockstep FIRST, then the battle (born frozen)
    await pageA.evaluate(s => { window.TakeoverNet.lockstep.stop(); window.TakeoverNet.lockstep.start(s, 'A'); }, seed);
    await pageB.evaluate(s => { window.TakeoverNet.lockstep.stop(); window.TakeoverNet.lockstep.start(s, 'B'); }, seed);
    await pageA.evaluate(l => window.TakeoverNet.activate({ levelId: l, team: 0, seed: 42, startInMs: 50 }), lv.id);
    await pageB.evaluate(l => window.TakeoverNet.activate({ levelId: l, team: 1, seed: 42, startInMs: 50 }), lv.id);
    await Promise.all([
      pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
      pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
    ]);
    // let the intro windows build via the rAF pump before simulating events
    await pageA.waitForTimeout(2500);
    await pageB.waitForTimeout(500);
    for (let b = 0; b < TICKS / BURST; b++) {
      await pageA.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, BURST);
      await pageB.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, BURST);
      await pageA.waitForTimeout(20);
      await pageB.waitForTimeout(20);
    }
    const ha = await pageA.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
    const hb = await pageB.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
    ok = ha.f === hb.f && ha.h === hb.h && errorsA.length === 0 && errorsB.length === 0;
    note = 'frame ' + ha.f + '/' + hb.f + ' hash ' + (ha.h === hb.h ? '==' : '!=') + ' (' + ha.h + '/' + hb.h + ') errs=' + (errorsA.length + errorsB.length);
  } catch (e) {
    note = 'FAIL: ' + String(e).slice(0, 110);
  }
  pageA.off('pageerror', onErrA);
  pageB.off('pageerror', onErrB);
  results.push({ id: lv.id, name: lv.name, ok, note });
  console.log('L' + lv.id + ' ' + lv.name + ': ' + (ok ? 'OK' : 'BROKEN') + ' - ' + note);
}

const good = results.filter(r => r.ok).map(r => r.id);
console.log('PLAYABLE LEVELS:', JSON.stringify(good));
console.log('BROKEN LEVELS:', JSON.stringify(results.filter(r => !r.ok)));

// swapped-sides spot check: host plays the enemy side, guest the own side —
// the mirror must hold regardless of the assignment
const SWAP_LEVELS = [0, 6, 14, 29];
for (const lv of SWAP_LEVELS.filter(id => good.includes(id))) {
  const seed = 2000 + lv.id * 11;
  let ok = false, note = '';
  try {
    await pageA.evaluate(s => { window.TakeoverNet.lockstep.stop(); window.TakeoverNet.lockstep.start(s, 'A'); }, seed);
    await pageB.evaluate(s => { window.TakeoverNet.lockstep.stop(); window.TakeoverNet.lockstep.start(s, 'B'); }, seed);
    await pageA.evaluate(l => window.TakeoverNet.activate({ levelId: l, team: 1, seed: 42, startInMs: 50 }), lv);
    await pageB.evaluate(l => window.TakeoverNet.activate({ levelId: l, team: 0, seed: 42, startInMs: 50 }), lv);
    await Promise.all([
      pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
      pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
    ]);
    await pageA.waitForTimeout(2500);
    await pageB.waitForTimeout(500);
    for (let b = 0; b < TICKS / BURST; b++) {
      await pageA.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, BURST);
      await pageB.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, BURST);
      await pageA.waitForTimeout(20);
      await pageB.waitForTimeout(20);
    }
    const ha = await pageA.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
    const hb = await pageB.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash() }));
    ok = ha.f === hb.f && ha.h === hb.h;
    note = 'frame ' + ha.f + '/' + hb.f + ' hash ' + (ha.h === hb.h ? '==' : '!=') + ' (' + ha.h + '/' + hb.h + ')';
  } catch (e) {
    note = 'FAIL: ' + String(e).slice(0, 110);
  }
  console.log('SWAP L' + lv + ': ' + (ok ? 'OK' : 'BROKEN') + ' - ' + note);
  if (!ok) process.exitCode = 1;
}
await browser.close(); srv.close();
process.exit(0);
