// 选阵营界面：四面旗点任意位置都能进对应阵营的地图，且鼠标停在旗上时画面不抖。
// 这两条都是曾经的线上问题：
//  1) 旗帜按钮只有上半部分能点中，点下半部毫无反应；
//  2) 悬停态美术比常态大一圈，命中判定反复进出，整面旗不停放大缩小（闪屏）。
import assert from 'node:assert/strict';
import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const srv = await startServer({ rootDir: fileURLToPath(new URL('../..', import.meta.url)), port: 0 });
const browser = await launchBrowser();
const md5 = (b) => createHash('md5').update(b).digest('hex');

const { page, errors } = await openPage(browser, srv.port, { timeout: 60000 });
await page.evaluate(() => window.TakeoverNet.test.gameApp().screenManager.get_topState().ShowChooseWindow());
await page.waitForTimeout(1500);

const box = async (i) => page.evaluate((i) => {
  const s = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const b = s.choose_.getChildByName('button_start_' + i + '_');
  return { ...window.TakeoverNet.test.globalPos(b), w: Math.round(b.get_width()), h: Math.round(b.get_height()) };
}, i);

// 1) 悬停稳定性：鼠标停在旗面上不动，连续截图应完全一致
const b1 = await box(1);
await page.mouse.move(b1.x + Math.round(b1.w / 2), b1.y + Math.round(b1.h / 2));
await page.waitForTimeout(800);
const shots = [];
for (let k = 0; k < 8; k++) {
  shots.push(md5(await page.screenshot()));
  await page.waitForTimeout(220);
}
assert.equal(new Set(shots).size, 1, `hover over a banner must not repaint (got ${new Set(shots).size} distinct frames)`);

// 2) 四面旗分别点「下半部分」（按钮命中不到的区域），都要进到对应阵营的地图
for (const i of [0, 1, 2, 3]) {
  const { page: pg } = await openPage(browser, srv.port, { timeout: 60000 });
  await pg.evaluate(() => window.TakeoverNet.test.gameApp().screenManager.get_topState().ShowChooseWindow());
  await pg.waitForTimeout(1300);
  const pb = await pg.evaluate((i) => {
    const s = window.TakeoverNet.test.gameApp().screenManager.get_topState();
    const b = s.choose_.getChildByName('button_start_' + i + '_');
    return { ...window.TakeoverNet.test.globalPos(b), w: Math.round(b.get_width()), h: Math.round(b.get_height()) };
  }, i);
  await pg.mouse.click(pb.x + Math.round(pb.w / 2), pb.y + Math.round(pb.h * 0.8));
  await pg.waitForFunction(() => {
    const s = window.TakeoverNet.test.gameApp().screenManager.get_topState();
    return s && s.__class__ && s.__class__.__name__ === 'ui.MapScr';
  }, null, { timeout: 30000 });
  const got = await pg.evaluate(() => {
    const app = window.TakeoverNet.test.gameApp();
    const s = app.screenManager.get_topState();
    const comp = s.gm_ctx_.profile.selectedCompany();
    return { top: s.__class__.__name__, company: window.TakeoverNet.test.ctx().company_id, selected: comp ? comp.info().id() : null, transitionOn: !!app.transitionOn };
  });
  assert.equal(got.company, i, `banner ${i} must start company ${i} (got ${got.company})`);
  assert.equal(got.transitionOn, false, `transition must settle after picking banner ${i}`);
  await pg.close();
}

assert.equal(errors.length, 0, `no page errors (got ${errors.slice(0, 2).join(' | ')})`);

console.log('PASS choose-flags');
await browser.close();
srv.close();
