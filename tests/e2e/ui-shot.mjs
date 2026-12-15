import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';

// 联机大厅 UI 截图脚本（不进 run-all，手动跑）：
//   node tests/e2e/ui-shot.mjs before     -> docs/ui/before-lobby.png
//   node tests/e2e/ui-shot.mjs after      -> docs/ui/after-closed.png / after-lobby.png / after-room.png
//   node tests/e2e/ui-shot.mjs after --editor   -> 额外截 docs/ui/after-editor.png
// 只读取 DOM 选择器做操作，不校验任何断言（视觉回归用眼睛看）。

process.env.TK_EDGE_PROFILE = '0';

const mode = process.argv[2] === 'before' ? 'before' : 'after';
const withEditor = process.argv.includes('--editor');
const root = fileURLToPath(new URL('../..', import.meta.url));
const outDir = path.join(root, 'docs', 'ui');
fs.mkdirSync(outDir, { recursive: true });

const VIEW = { width: 1440, height: 900 };

const srv = await startServer({ rootDir: root, port: 0 });
const browser = await launchBrowser();

// 截面板：以面板盒子为中心留白，避免整张 1440x900 的游戏画面抢视线
async function shotPanel(page, name, pad = 26) {
  const box = await page.locator('#tk-lobby .tk-panel').boundingBox();
  const clip = box
    ? {
        x: Math.max(0, Math.round(box.x - pad)),
        y: Math.max(0, Math.round(box.y - pad)),
        width: Math.min(VIEW.width - Math.max(0, Math.round(box.x - pad)), Math.round(box.width + pad * 2)),
        height: Math.min(VIEW.height - Math.max(0, Math.round(box.y - pad)), Math.round(box.height + pad * 2)),
      }
    : undefined;
  await page.screenshot({ path: path.join(outDir, name), clip });
  console.log('[shot]', name, clip ? `${clip.width}x${clip.height}` : 'full');
}

async function shotFull(page, name) {
  await page.screenshot({ path: path.join(outDir, name) });
  console.log('[shot]', name);
}

const { page: pageA, errors: errorsA } = await openPage(browser, srv.port);
await pageA.setViewportSize(VIEW);
// 让面板浮在真实的战报画面上：先起一局单机战斗再截图（失败就退化成菜单背景）
await pageA.evaluate(() => window.TakeoverNet.activate({ levelId: 0, team: 0 })).catch(() => {});
await pageA.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 90000 })
  .catch(() => console.warn('[shot] battle not up, background stays on menu'));

if (mode === 'before') {
  await pageA.click('#tk-lobby .tk-open-btn');
  await pageA.waitForTimeout(400);
  await shotPanel(pageA, 'before-lobby.png');
  await shotFull(pageA, 'before-closed.png');
} else {
  // 1) 关闭态：只有右下角入口按钮
  await shotFull(pageA, 'after-closed.png');
  const btn = await pageA.locator('#tk-lobby .tk-open-btn').boundingBox();
  if (btn) {
    await pageA.screenshot({
      path: path.join(outDir, 'after-closed.png'),
      clip: { x: Math.round(btn.x - 40), y: Math.round(btn.y - 40), width: Math.round(btn.width + 80), height: Math.round(btn.height + 80) },
    });
  }

  // 2) 空态大厅
  await pageA.click('#tk-lobby .tk-open-btn');
  await pageA.waitForTimeout(500);
  await shotPanel(pageA, 'after-lobby.png');

  // 3) 两人同房：A 建房、B 输码加入、各发一条聊天、房主换关看席位
  const { page: pageB } = await openPage(browser, srv.port);
  await pageB.setViewportSize(VIEW);
  await pageA.fill('#tk-lobby .tk-name', '铁壁公爵');
  await pageA.click('#tk-lobby .tk-create');
  await pageA.waitForFunction(() => /^[A-Z0-9]{4}$/.test(document.querySelector('#tk-lobby .tk-code').textContent), null, { timeout: 8000 });
  const code = await pageA.evaluate(() => document.querySelector('#tk-lobby .tk-code').textContent);

  await pageB.click('#tk-lobby .tk-open-btn');
  await pageB.fill('#tk-lobby .tk-name', '荆棘女伯');
  await pageB.fill('#tk-lobby .tk-join-code', code);
  await pageB.click('#tk-lobby .tk-join');
  await pageA.waitForFunction(() => document.querySelectorAll('#tk-lobby .tk-players li').length === 2, null, { timeout: 8000 });

  for (const [pg, text] of [[pageA, '我从西侧压上，你守住桥头。'], [pageB, '收到，投石车已就位。']]) {
    await pg.fill('#tk-lobby .tk-chat-in', text);
    await pg.press('#tk-lobby .tk-chat-in', 'Enter');
  }
  // 房主换到多阵营关卡，让席位表格有内容
  const opts = await pageA.$$eval('#tk-lobby .tk-level option', els => els.map(e => e.value));
  if (opts.length > 2) await pageA.selectOption('#tk-lobby .tk-level', opts[2]).catch(() => {});
  if (opts.includes('2')) await pageA.selectOption('#tk-lobby .tk-level', '2').catch(() => {});
  await pageA.waitForTimeout(900);
  // 聊天输入框获得过焦点会把面板体滚到底，截图前回到顶部
  await pageA.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const b = document.querySelector('#tk-lobby .tk-body');
    if (b) b.scrollTop = 0;
  });
  await pageA.waitForTimeout(200);
  await shotPanel(pageA, 'after-room.png', 30);

  if (process.argv.includes('--overlays')) {
    // 告警条：#tk-desync / #tk-stall 由 bridge.js 用内联样式创建，这里调真接口
    await pageA.evaluate(() => {
      if (window.TakeoverNet.desyncBanner) window.TakeoverNet.desyncBanner(true);
      if (window.TakeoverNet._stallNotice) window.TakeoverNet._stallNotice(true);
    });
    await pageA.waitForTimeout(400);
    await pageA.screenshot({ path: path.join(outDir, 'after-banners.png'), clip: { x: 0, y: 0, width: VIEW.width, height: 120 } });
    console.log('[shot] after-banners.png');
    await pageA.evaluate(() => {
      if (window.TakeoverNet.desyncBanner) window.TakeoverNet.desyncBanner(false);
      if (window.TakeoverNet._stallNotice) window.TakeoverNet._stallNotice(false);
    });

    // 结算卡：结构与 lobby.js showResult() 一致（该函数未对外暴露，这里复刻 DOM 看样式）
    await pageA.evaluate(() => {
      let el = document.getElementById('tk-result');
      if (!el) {
        el = document.createElement('div');
        el.id = 'tk-result';
        el.innerHTML = '<div class="tk-result-box"><span class="tk-result-kicker">战报</span>' +
          '<span class="tk-result-text"></span><div class="tk-result-sub">点击任意处返回游戏</div>' +
          '<div class="tk-result-actions">' +
          '<button class="tk-result-btn tk-result-primary" type="button">返回大厅</button>' +
          '<button class="tk-result-btn tk-result-copy" type="button">复制房间码</button>' +
          '</div></div>';
        document.body.appendChild(el);
      }
      el.querySelector('.tk-result-text').textContent = '胜利！';
      el.querySelector('.tk-result-box').className = 'tk-result-box tk-win';
      el.style.display = 'flex';
    });
    await pageA.waitForTimeout(500);
    await pageA.screenshot({ path: path.join(outDir, 'after-result.png'), clip: { x: 420, y: 230, width: 600, height: 380 } });
    console.log('[shot] after-result.png');
  }

  if (withEditor) {
    // 上一步的结算浮层盖住整屏，先收起来再点编辑器入口
    await pageA.evaluate(() => { const r = document.getElementById('tk-result'); if (r) r.style.display = 'none'; });
    await pageA.click('#tk-lobby .tk-ed-open-btn').catch(() => {});
    await pageA.waitForSelector('#tk-editor.tk-ed-open', { timeout: 8000 }).catch(() => {});
    await pageA.waitForTimeout(1200);
    const ed = await pageA.locator('#tk-editor .tk-ed-box').boundingBox();
    if (ed) {
      await pageA.screenshot({
        path: path.join(outDir, 'after-editor.png'),
        clip: {
          x: Math.max(0, Math.round(ed.x - 24)), y: Math.max(0, Math.round(ed.y - 24)),
          width: Math.round(ed.width + 48), height: Math.min(VIEW.height - Math.max(0, Math.round(ed.y - 24)), Math.round(ed.height + 48)),
        },
      });
      console.log('[shot] after-editor.png');
    }
  }
}

const allErrors = [...errorsA];
if (allErrors.length) console.warn('[shot] page errors:', allErrors.slice(0, 5));

await browser.close();
await srv.close();
console.log('[shot] done ->', outDir);
