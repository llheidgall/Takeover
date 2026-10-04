import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

// Per-level multiplayer validation: for EVERY campaign level, activate on two
// pages (team 0 / team 1), wait for both battles, settle, compare state hashes.
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const { chromium } = await import('playwright');
const browser = await chromium.launchPersistentContext(
  path.join(os.tmpdir(), 'tk-headed-probe'),
  { channel: 'msedge', headless: true, args: ['--disable-web-security'] });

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
    await pageA.evaluate(l => {
      window.TakeoverNet.lockstep.stop();
      window.TakeoverNet.activate({ levelId: l, team: 0, seed: 42, startInMs: 50 });
    }, lv.id);
    await pageB.evaluate(l => {
      window.TakeoverNet.lockstep.stop();
      window.TakeoverNet.activate({ levelId: l, team: 1, seed: 42, startInMs: 50 });
    }, lv.id);
    await Promise.all([
      pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
      pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
    ]);
    await pageA.evaluate(s => window.TakeoverNet.lockstep.start(s, 'A'), seed);
    await pageB.evaluate(s => window.TakeoverNet.lockstep.start(s, 'B'), seed);
    await pageA.waitForTimeout(4000);
    const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
    const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
    const desyncA = await pageA.evaluate(() => window.TakeoverNet.lockstep.desynced);
    const hashEq = ha === hb;
    ok = hashEq && !desyncA && errorsA.length === 0 && errorsB.length === 0;
    note = 'hash ' + (hashEq ? '==' : '!=') + ' (' + ha + '/' + hb + ') desync=' + desyncA + ' errs=' + (errorsA.length + errorsB.length);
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
  const seed = 2000 + lv * 11;
  let ok = false, note = '';
  try {
    await pageA.evaluate(l => {
      window.TakeoverNet.lockstep.stop();
      window.TakeoverNet.activate({ levelId: l, team: 1, seed: 42, startInMs: 50 });
    }, lv);
    await pageB.evaluate(l => {
      window.TakeoverNet.lockstep.stop();
      window.TakeoverNet.activate({ levelId: l, team: 0, seed: 42, startInMs: 50 });
    }, lv);
    await Promise.all([
      pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
      pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
    ]);
    await pageA.evaluate(s => window.TakeoverNet.lockstep.start(s, 'A'), seed);
    await pageB.evaluate(s => window.TakeoverNet.lockstep.start(s, 'B'), seed);
    await pageA.waitForTimeout(4000);
    const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
    const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
    ok = ha === hb;
    note = 'hash ' + (ok ? '==' : '!=') + ' (' + ha + '/' + hb + ')';
  } catch (e) {
    note = 'FAIL: ' + String(e).slice(0, 110);
  }
  console.log('SWAP L' + lv + ': ' + (ok ? 'OK' : 'BROKEN') + ' - ' + note);
  if (!ok) process.exitCode = 1;
}
await browser.close(); srv.close();
process.exit(0);
