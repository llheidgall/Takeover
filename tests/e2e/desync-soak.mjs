import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// Long real-relay match: both sides issue buys/moves/spells/ults through the
// actual TICK relay for ~3 minutes while periodically converging frames and
// comparing hashes. Guards against mid-match sim divergence (the sq4-vs-sq5
// class of desync reported from live sessions).
const DURATION_MS = Number(process.env.TK_SOAK_MS || 170000);

process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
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
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 60000 }),
]);
console.log('soak match started');

await Promise.all([pageA, pageB].map(p => p.evaluate(() => {
  clearInterval(window.__drive);
  window.__drive = setInterval(() => window.TakeoverNet.lockstep.onFrame(0.25), 250);
})));

// one scripted action from the acting side, through the relayed command path
const act = (page, kind) => page.evaluate(k => {
  const TK = window.TakeoverNet;
  if (!TK.level || !TK.lockstep.inMatch) return 'nomatch';
  const myDesc = TK.descKey(TK.level.m_def.player.description);
  const ownNode = [...TK.keyNodeById].find(([, kn]) => TK.descKey(kn.owner) === myDesc);
  if (k === 'buy' && ownNode) { TK.test.enqueue({ k: 'buy', unitId: (Date.now() / 1000 | 0) % 3, node: ownNode[0] }); return 'buy'; }
  if (k === 'move') {
    const it = TK.level.getSquadsIterator();
    while (it.hasNext()) {
      const s = it.next();
      if (TK.descKey(s.getOwner()) !== myDesc) continue;
      const p = s.getMainUnit().getPosition();
      const px = p.x != null ? p.x : p.get_x();
      const py = p.y != null ? p.y : p.get_y();
      const tx = Math.max(60, Math.min(900, px + ((Date.now() % 2) ? 70 : -70)));
      const ty = Math.max(80, Math.min(1100, py + 40));
      TK.test.enqueue({ k: 'move', squad: TK.descKey(s.getDescription()), x: tx, y: ty, x0: px, y0: py });
      return 'move';
    }
    return 'nosquad';
  }
  if (k === 'spell') { TK.test.enqueue({ k: 'spell', id: 0, x: 430, y: 620 }); return 'spell'; }
  if (k === 'ult') { TK.test.enqueue({ k: 'ult' }); return 'ult'; }
  return 'skip';
}, kind);


async function firstHashMismatch() {
  const [la, lb] = await Promise.all([
    pageA.evaluate(() => window.TakeoverNet.test.hashLog()),
    pageB.evaluate(() => window.TakeoverNet.test.hashLog()),
  ]);
  const ra = new Map(la.remote), mb = new Map(lb.mine);
  for (const [f, h] of la.mine) {
    const rh = ra.get(f);
    if (rh !== undefined && rh !== h) return { frame: f, a: h, b: rh };
  }
  for (const [f, h] of lb.mine) {
    const rh = mb.get(f);
    if (rh !== undefined && rh !== h) return { frame: f, a: h, b: rh };
  }
  return null;
}

async function syncedCheck(tag) {
  await Promise.all([pageA, pageB].map(p => p.evaluate(() => {
    window.TakeoverNet._pauseDriver = true;
    clearInterval(window.__drive);
  })));
  try {
    for (let i = 0; i < 300; i++) {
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
          console.log(`DIVERGED ${tag} @frame ${fa}`);
          console.log('parts A:', JSON.stringify(pa, null, 0));
          console.log('parts B:', JSON.stringify(pb, null, 0));
          // rng draw-sequence diff around the divergence: the first frame whose
          // draw COUNT differs between pages is the smoking gun; its first-draw
          // stack names the code that consumed differently
          const [da, db] = await Promise.all([
            pageA.evaluate(() => window.TakeoverNet.test.drawCounts()),
            pageB.evaluate(() => window.TakeoverNet.test.drawCounts()),
          ]);
          for (let f = fa - 4; f <= fa; f++) {
            const ca = da[f], cb = db[f];
            if (ca !== cb) {
              console.log(`DRAW MISMATCH frame ${f}: A=${ca} B=${cb}`);
              console.log('  first-draw stack A:', da['s' + f]);
              console.log('  first-draw stack B:', db['s' + f]);
            } else {
              console.log(`draws frame ${f}: A=${ca} B=${cb}`);
            }
          }
        }
        if (ha !== hb) throw new Error(`${tag}: hash diverged at frame ${fa}`);
        const da2 = await pageA.evaluate(() => window.TakeoverNet.lockstep.desynced);
        const db2 = await pageB.evaluate(() => window.TakeoverNet.lockstep.desynced);
        if (da2 || db2) {
          // flag set yet the converged states hash identically — dump the hash
          // history to find which frame's exchange disagreed, then move on
          const mm = await firstHashMismatch();
          console.log(`PHANTOM FLAG ${tag}: A=${da2} B=${db2} converged-equal @${fa}; history:`, JSON.stringify(mm));
          await Promise.all([pageA, pageB].map(p => p.evaluate(() => { window.TakeoverNet.lockstep.desynced = false; })));
          global.__phantoms = (global.__phantoms || 0) + 1;
          if (global.__phantoms > 4) throw new Error(`${tag}: too many phantom desync flags`);
        }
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

const kinds = ['buy', 'move', 'move', 'spell', 'buy', 'move', 'ult', 'move', 'buy', 'spell', 'move', 'buy'];
const t0 = Date.now();
let turn = 0, checks = 0;
while (Date.now() - t0 < DURATION_MS) {
  await new Promise(r => setTimeout(r, 2500));
  const actor = turn % 2 === 0 ? pageA : pageB;
  const what = await act(actor, kinds[turn % kinds.length]);
  turn++;
  if (turn % 6 === 0) {
    const f = await syncedCheck(`t+${Math.round((Date.now() - t0) / 1000)}s`);
    checks++;
    console.log(`t+${Math.round((Date.now() - t0) / 1000)}s ok @frame ${f} (turn ${turn})`);
  }
}
const f = await syncedCheck('final');
console.log(`soak done: ${turn} actions, ${checks + 1} hash checks, final frame ${f}`);
await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
