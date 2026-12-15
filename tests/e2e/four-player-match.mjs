import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

// 4-player melee: one room, four pages, four factions — each human claims a
// seat by join order (p1..p4), all four battles stay hash-identical.
const TICKS = 120, BURST = 8;
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const pages = [];
for (let i = 0; i < 4; i++) {
  const { page } = await openPage(browser, srv.port);
  pages.push(page);
}

// lobby: P1 creates, others join by code
await pages[0].click('#tk-lobby .tk-open-btn');
await pages[0].fill('#tk-lobby .tk-name', '甲');
await pages[0].click('#tk-lobby .tk-create');
await pages[0].waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.querySelector('#tk-lobby .tk-code').textContent), null, { timeout: 5000 });
const code = await pages[0].evaluate(() => document.querySelector('#tk-lobby .tk-code').textContent);
for (let i = 1; i < 4; i++) {
  await pages[i].click('#tk-lobby .tk-open-btn');
  await pages[i].fill('#tk-lobby .tk-name', '玩家' + (i + 1));
  await pages[i].fill('#tk-lobby .tk-join-code', code);
  await pages[i].click('#tk-lobby .tk-join');
}
await pages[3].waitForFunction(() => document.querySelectorAll('#tk-lobby .tk-players li').length === 4, null, { timeout: 8000 });
console.log('4 players in room', code);

// host picks the 4-faction custom map; seats default p1..p4
const mapDef = {
  name: '四方混战', baseLevel: 19, camp: 0, enemyRace: 1,
  nodes: [
    { id: 10, x: 150, y: 100, type: 'castle', color: 'green' },
    { id: 20, x: 360, y: 90, type: 'town', color: 'red' },
    { id: 30, x: 560, y: 110, type: 'castle', color: 'purple' },
    { id: 40, x: 170, y: 330, type: 'town', color: 'blue' },
    { id: 50, x: 360, y: 350, type: 'castle', color: 'blue' },
    { id: 60, x: 560, y: 330, type: 'town', color: 'red' },
    // special node types: the ogre branch reads marker.get_x()/get_y()
    { id: 70, x: 250, y: 200, type: 'ogre', color: 'green' },
    { id: 80, x: 470, y: 200, type: 'ogre', color: 'purple' },
    { id: 90, x: 300, y: 150, type: 'chest', color: 'red' },
    { id: 100, x: 420, y: 290, type: 'build', color: 'blue' },
    { id: 110, x: 300, y: 300, type: 'build', color: 'green' },
  ],
  edges: [['010', '020'], ['010', '040'], ['020', '030'], ['030', '060'], ['040', '050'],
          ['050', '060'], ['020', '060'], ['030', '050'], ['010', '030'], ['040', '020'],
          ['070', '020'], ['080', '030'], ['090', '020'], ['100', '050'], ['110', '040']],
};
const seats = await pages[0].evaluate(d => {
  const id = window.TakeoverNet.test.registerCustomMap(d);
  // select the custom level for the room (the LEVEL relay carries the mapDef)
  const lv = document.querySelector('#tk-lobby .tk-level');
  let opt = [...lv.options].find(o => +o.value >= 100);
  if (!opt) { lv.innerHTML += `<option value="${id}">自定义</option>`; opt = lv.querySelector(`option[value="${id}"]`); }
  lv.value = String(id);
  lv.dispatchEvent(new Event('change'));
  return { id, seats: window.TakeoverNet.test.getLevelSeats(id) };
}, mapDef);
console.log('map', seats.id, 'roster', JSON.stringify(seats.seats));
assert.equal(seats.seats.length, 4, '4-faction roster');
await pages[3].waitForFunction(() => +document.querySelector('#tk-lobby .tk-level').value >= 100, null, { timeout: 8000 });

// all four ready
for (const p of pages) await p.click('#tk-lobby .tk-ready-btn');
await Promise.all(pages.map(p => p.waitForFunction(() => window.TakeoverNet.ready === true, null, { timeout: 90000 })));
console.log('4-player battle up');

// pump deterministically and compare all four hashes
for (let b = 0; b < TICKS / BURST; b++) {
  for (const p of pages) {
    await p.evaluate(n => { for (let i = 0; i < n; i++) window.TakeoverNet.test.step([], []); }, BURST);
  }
  await pages[0].waitForTimeout(15);
  await pages[3].waitForTimeout(15);
}
// converge: the relay driver can still deliver a late batch and push a page
// past the others right after we pump — loop until the frames stay put
// stop the live relay drivers first — while they run, batches keep arriving
// and pages advance independently, so a frame-aligned comparison is a race
for (const p of pages) {
  await p.evaluate(() => { window.TakeoverNet._pauseDriver = true; });
}
async function converged() {
  for (let i = 0; i < 60; i++) {
    const fs = [];
    for (const p of pages) fs.push(await p.evaluate(() => window.TakeoverNet.lockstep.frame));
    const mx = Math.max(...fs);
    if (fs.every(f => f === mx)) {
      // stability check: nobody advances on the next sample
      const fs2 = [];
      for (const p of pages) fs2.push(await p.evaluate(() => window.TakeoverNet.lockstep.frame));
      if (fs2.every(f => f === mx)) return mx;
      continue;
    }
    for (let j = 0; j < pages.length; j++) {
      while (fs[j] < mx) { await pages[j].evaluate(() => window.TakeoverNet.test.step([], [])); fs[j]++; }
    }
  }
  throw new Error('four pages never converged');
}
const commonFrame = await converged();
console.log('converged at frame', commonFrame);
const hashes = [];
for (const p of pages) {
  hashes.push(await p.evaluate(() => ({ f: window.TakeoverNet.lockstep.frame, h: window.TakeoverNet.stateHash(),
    my: window.TakeoverNet.descKey(window.TakeoverNet.level.player().description) })));
}
console.log('hashes:', JSON.stringify(hashes));
for (const h of hashes) {
  assert.equal(h.f, hashes[0].f, 'frames aligned');
  assert.equal(h.h, hashes[0].h, 'hash parity across 4 players');
}
// each page controls a DIFFERENT combatant (p1..p4 on distinct roster slots)
const mine = new Set(hashes.map(h => h.my));
assert.equal(mine.size, 4, 'four distinct player combatants: ' + JSON.stringify([...mine]));
await browser.close(); srv.close();
console.log('PASS');
process.exit(0);
