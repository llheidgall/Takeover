import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';

// Minimal diagnosis: activate WITHOUT lockstep, poll bridge state, capture console.
process.env.TK_EDGE_PROFILE = '0';

const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const { page, errors } = await openPage(browser, srv.port);
const consoleMsgs = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(m.type() + ': ' + m.text().slice(0, 200)); });

await page.evaluate(() => window.TakeoverNet.activate({ levelId: 0, team: 0, seed: 42, startInMs: 100 }));
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(2500);
  const st = await page.evaluate(() => ({
    active: window.TakeoverNet.active,
    level: !!window.TakeoverNet.level,
    lockAI: window.TakeoverNet.level ? window.TakeoverNet.level.lockAI : null,
    battleScr: !!window.TakeoverNet.battleScr,
    lockstepInMatch: window.TakeoverNet.lockstep.inMatch,
  })).catch(e => ({ evalErr: String(e).slice(0, 150) }));
  console.log(`t+${(i + 1) * 2.5}s`, JSON.stringify(st), 'errors:', errors.length, 'console:', consoleMsgs.slice(-3).join(' | '));
  if (st.level) break;
}
await browser.close(); srv.close();
process.exit(0);
