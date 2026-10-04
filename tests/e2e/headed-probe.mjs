import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert';

// Minimal isolation: enqueue a normalized build command, watch the relay and
// the apply, and check whether the build place type changes on both pages.
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const { chromium } = await import('playwright');
const browser = await chromium.launchPersistentContext(
  path.join(os.tmpdir(), 'tk-headed-probe'),
  { channel: 'msedge', headless: true, args: ['--disable-web-security'] });

const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);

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
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 }),
]);
console.log('battles up, code', code);

for (const p of [pageA, pageB]) {
  await p.evaluate(() => {
    window.__applyLog = [];
    const orig = window.TKCmd.apply;
    window.TKCmd.apply = function (level, cmd, side) {
      window.__applyLog.push(`apply ${cmd.k} side=${side} node=${cmd.node || ''} type=${cmd.type && cmd.type._hx_index != null ? 'enum' + cmd.type._hx_index : cmd.type}`);
      return orig(level, cmd, side);
    };
  });
}

// B's horde node has build places; enqueue the build DIRECTLY (normalized type 2 = Mine)
const target = await pageB.evaluate(() => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  for (const [id, kn] of TK.keyNodeById) {
    try {
      if (!lv.checkPlayerControll(kn.owner)) continue;
      const n = lv.m_nodes.getObject(kn.nodeDescription);
      const ps = lv.findBuildPlaceByLocationNum(n.locationNum);
      for (const p of ps) {
        if (p.getType()._hx_index === 0) return { nodeId: TK.nodeIdOfContent(p), gold: Math.round(lv.player().getGold()) };
      }
    } catch (e) { }
  }
  return null;
});
console.log('empty build place:', JSON.stringify(target));

assert.ok(target && target.nodeId, 'empty build place found on B side');
await pageB.evaluate(nodeId => window.TakeoverNet.test.enqueue({ k: 'build', node: nodeId, type: 2 }), target.nodeId);
console.log('build enqueued (Mine)');

for (let i = 0; i < 6; i++) {
  await pageB.waitForTimeout(2000);
  const st = await pageB.evaluate(() => {
    const TK = window.TakeoverNet;
    const lv = TK.level;
    let placeType = null;
    const it = lv.getBuildPlace().getStorageIterator();
    while (it.hasNext()) {
      const bp = it.next();
      try { if (TK.descKey(bp.nodeDescription) === 'node#6') placeType = bp.getType()._hx_index; } catch (e) { }
    }
    return {
      pending: TK.lockstep.pendingLocal.length, frame: TK.lockstep.frame,
      stalled: !TK.lockstep.batches.has(TK.lockstep.frame + 1), placeType,
      gold: Math.round(TK.level.player().getGold()),
    };
  }).catch(e => ({ err: String(e).slice(0, 120) }));
  const applyLog = await pageB.evaluate(() => (window.__applyLog || []).slice(-3)).catch(() => []);
  console.log(`t+${(i + 1) * 2}s`, JSON.stringify(st), '|', JSON.stringify(applyLog));
}
await browser.close(); srv.close();
process.exit(0);
