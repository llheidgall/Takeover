import { startServer } from '../../server/server.js';
import { openPage } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

// Diagnostic: activate one level on two pages, capture console + pageerrors.
const LEVEL = Number(process.argv[2] || 3);
process.env.TK_EDGE_PROFILE = '0';
const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const { chromium } = await import('playwright');
const browser = await chromium.launchPersistentContext(
  path.join(os.tmpdir(), 'tk-diag-' + Date.now()),
  { channel: 'msedge', headless: true, args: ['--disable-web-security'] });

const { page: pageA } = await openPage(browser, srv.port);
const { page: pageB } = await openPage(browser, srv.port);
for (const [tag, pg] of [['A', pageA], ['B', pageB]]) {
  pg.on('console', m => { const t = m.text(); if (/TakeoverNet|error|Error|fail/i.test(t)) console.log('[' + tag + ' console] ' + t.slice(0, 300)); });
  pg.on('pageerror', e => console.log('[' + tag + ' PAGEERROR] ' + String(e).slice(0, 500) + '\n    ' + String(e.stack || '').split('\n').slice(1, 4).join('\n    ')));
}
await pageA.evaluate(l => window.TakeoverNet.activate({ levelId: l, team: 0, seed: 42, startInMs: 50 }), LEVEL);
await pageB.evaluate(l => window.TakeoverNet.activate({ levelId: l, team: 1, seed: 42, startInMs: 50 }), LEVEL);
try {
  await Promise.all([
    pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 25000 }),
    pageB.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 25000 }),
  ]);
  console.log('READY');
  await pageA.waitForTimeout(2000);
  console.log('hashA=' + await pageA.evaluate(() => window.TakeoverNet.stateHash()));
  console.log('hashB=' + await pageB.evaluate(() => window.TakeoverNet.stateHash()));
} catch (e) { console.log('NOT READY: ' + String(e).slice(0, 100)); }
await browser.close(); srv.close(); process.exit(0);
