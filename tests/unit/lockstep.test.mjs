import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../../server/server.js';
import { openPage, startBattle } from '../e2e/helpers.mjs';
import { chromium } from 'playwright';

describe('lockstep determinism', () => {
  it('same seed + actions → same state hash', async () => {
    const srv = await startServer({ rootDir: '.', port: 0 });
    const browser = await chromium.launch();
    const { page: p1 } = await openPage(browser, srv.port);
    const { page: p2 } = await openPage(browser, srv.port);

    await startBattle(p1, { levelId: 0, team: 0, seed: 99, startInMs: 50 });
    await startBattle(p2, { levelId: 0, team: 0, seed: 99, startInMs: 50 });

    await p1.evaluate(() => window.TakeoverNet.lockstep.start(99, 'A'));
    await p2.evaluate(() => window.TakeoverNet.lockstep.start(99, 'B'));

    const buyCmd = { type: 'buySquad', args: ['057', 'GUARDS_T1_W'] };
    await p1.evaluate(c => window.TakeoverNet.test.step([c], []), buyCmd);
    await p2.evaluate(c => window.TakeoverNet.test.step([c], []), buyCmd);

    for (let i = 0; i < 5; i++) {
      await p1.evaluate(() => window.TakeoverNet.test.step([], []));
      await p2.evaluate(() => window.TakeoverNet.test.step([], []));
    }

    const [h1, h2] = await Promise.all([
      p1.evaluate(() => window.TakeoverNet.stateHash()),
      p2.evaluate(() => window.TakeoverNet.stateHash())
    ]);

    assert.equal(h1, h2, 'state hashes must match under lockstep');
    await browser.close();
    await srv.close();
  });

  it('detects desync on hash mismatch', async () => {
    const srv = await startServer({ rootDir: '.', port: 0 });
    const browser = await chromium.launch();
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
    await browser.close();
    await srv.close();
  });
});
