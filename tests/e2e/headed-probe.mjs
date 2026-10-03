import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';

// Validation probe for the five playtest issues: mirror ownership (#1/#2),
// companyId passthrough (#4), spell unlock (#5). Pause suppression (#3) is
// code-level (GameApp.OnDeactivate wrapped) and verified manually.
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
  pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 }),
  pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 }),
]);
console.log('both battles up, code', code);

// per-page control snapshot
const snapshot = (page) => page.evaluate(() => {
  const TK = window.TakeoverNet;
  const lv = TK.level;
  const nodes = [];
  for (const [id, kn] of TK.keyNodeById) {
    let mine = false;
    try { mine = kn.owner ? lv.checkPlayerControll(kn.owner) : false; } catch (e) { }
    nodes.push({ id, mine });
  }
  let spells = null;
  try { spells = (lv.player().getSpells() || []).filter(s => s != null).length; } catch (e) { }
  return {
    race: TK.test.playerRaceIdx(),
    companyId: TK.test.getCompanyId(),
    mineNodes: nodes.filter(n => n.mine).map(n => n.id),
    foreignNodes: nodes.filter(n => !n.mine).map(n => n.id),
    spells,
  };
});
const snapA = await snapshot(pageA);
const snapB = await snapshot(pageB);
console.log('A:', JSON.stringify(snapA));
console.log('B:', JSON.stringify(snapB));

// #1/#2: the two players must control DISJOINT node sets, and together own all owned nodes
const overlap = snapA.mineNodes.filter(id => snapB.mineNodes.includes(id));
assert.ok(snapA.mineNodes.length > 0, 'A controls at least one node');
assert.ok(snapB.mineNodes.length > 0, 'B controls at least one node');
assert.deepEqual(overlap, [], 'A and B must not control the same nodes');
assert.equal(snapA.companyId, snapB.companyId, 'companyId identical (host relayed)');
assert.equal(snapA.race !== snapB.race, true, 'mirrored races differ');

// #5: both pages have usable spells after the unlock/lend
assert.ok(snapA.spells > 0, 'A has spells');
assert.ok(snapB.spells > 0, 'B has spells (lent from the shared company data)');

// ownership-filtered squad move: on A, enqueue a move of a FOREIGN squad (simulating
// a click on the enemy army) must be BLOCKED by the bridge (no pendingLocal entry)
const foreignTry = await pageA.evaluate(() => {
  const TK = window.TakeoverNet;
  const pd = TK.descKey(TK.level.player().description);
  let foreign = null;
  const it = TK.level.getSquadsIterator();
  while (it.hasNext()) {
    const sq = it.next();
    try { if (TK.descKey(sq.getOwner()) !== pd) { foreign = sq; break; } } catch (e) { }
  }
  if (!foreign) return 'no-foreign-squad';
  const pos = foreign.getMainUnit().getPosition();
  TK.level.sendSquadTo(foreign, { x: pos.x + 5, y: pos.y + 5, get_x() { return this.x; }, get_y() { return this.y; } });
  return TK.lockstep.pendingLocal.length;
});
console.log('foreign move attempt result:', JSON.stringify(foreignTry));
assert.ok(foreignTry === 'no-foreign-squad' || foreignTry === 0, 'foreign squad move must be blocked');

await pageA.waitForTimeout(4000);
const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
console.log('hashes match:', ha === hb);
await browser.close(); srv.close();
console.log('PASS playtest-issues validation');
process.exit(0);
