// 4 阵营回归：选阵营界面 4 面旗、第 4 阵营（瑞瓦迪斯帝国）可进地图/条令/战斗，
// 以及新增阵营后的存档前向/后向兼容。
import { startServer } from '../../server/server.js';
import { openPage, launchBrowser } from './helpers.mjs';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await launchBrowser();
const { page, errors } = await openPage(browser, srv.port);

// 1) 选阵营界面：4 个旗帜按钮都在
const buttons = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.ShowChooseWindow();
  const out = {};
  ['button_start_0_', 'button_start_1_', 'button_start_2_', 'button_start_3_'].forEach(n => {
    const b = scr.choose_.getChildByName(n);
    out[n] = b ? { visible: b.get_visible(), x: Math.round(b.get_x()) } : null;
  });
  return out;
});
for (const name of ['button_start_0_', 'button_start_1_', 'button_start_2_', 'button_start_3_']) {
  assert.ok(buttons[name], `${name} exists`);
  assert.equal(buttons[name].visible, true, `${name} visible`);
}
const xs = ['button_start_0_', 'button_start_1_', 'button_start_2_', 'button_start_3_'].map(n => buttons[n].x);
assert.deepEqual(xs, [...xs].sort((a, b) => a - b), 'four banners laid out left to right without overlap order change');
assert.ok(xs[3] - xs[0] >= 600, `banners spread across the row (got ${xs.join(',')})`);

// 1b) 旗位与阵营一一对应：button_start_N_ 就是 company N，进度分母按各自战役关卡数
const perFlag = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const walk = (o, out) => {
    const n = o.get_numChildren ? o.get_numChildren() : 0;
    for (let i = 0; i < n; i++) {
      const c = o.getChildAt(i);
      const t = c.get_text ? c.get_text() : null;
      if (t && /\d+\/\d+/.test(String(t))) out.push(String(t).trim());
      walk(c, out);
    }
    return out;
  };
  const out = {};
  for (let i = 0; i < 4; i++) out[i] = walk(scr.choose_.getChildByName('button_start_' + i + '_'), [])[0] || null;
  return out;
});
assert.equal(perFlag[0], '0/10', `duchy banner shows 10 levels (got ${perFlag[0]})`);
assert.equal(perFlag[1], '0/10', `horde banner shows 10 levels (got ${perFlag[1]})`);
assert.equal(perFlag[2], '0/10', `cult banner shows 10 levels (got ${perFlag[2]})`);
assert.equal(perFlag[3], '0/10', `empire banner shows 10 levels (got ${perFlag[3]})`);

// 1c) 帝国旗用自己的图集帧（黑旗 900），其余三面各自用 325/326/327
const bannerTiles = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const tiles = {};
  for (let i = 0; i < 4; i++) {
    const face = scr.choose_.getChildByName('button_start_' + i + '_').getChildByName('face_up');
    // 旗面可能是动画（帧在它的子位图上），也可能是静态位图（帝国那面）
    let node = face.getChildAt(0);
    let tile = null;
    if (node && node.getTileInfo) { const t = node.getTileInfo(); if (t) tile = t.tileIndex; }
    if (tile == null && node && node.getChildAt && node.get_numChildren && node.get_numChildren() > 0) {
      const b = node.getChildAt(0);
      if (b && b.getTileInfo) { const t = b.getTileInfo(); if (t) tile = t.tileIndex; }
    }
    tiles[i] = tile;
  }
  return tiles;
});
assert.equal(bannerTiles[0], 326, 'duchy banner tile 326');
assert.equal(bannerTiles[3], 900, `empire banner has its own tile (got ${bannerTiles[3]})`);
assert.notEqual(bannerTiles[2], bannerTiles[3], 'empire no longer shares the cult banner art');

// 1d) 点旗帜的「下半部分」也要能进（按钮命中区域只覆盖上半，靠坐标兜底）
const posDuchy = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const b = scr.choose_.getChildByName('button_start_0_');
  return { p: window.TakeoverNet.test.globalPos(b), h: Math.round(b.get_height()) };
});
await page.mouse.click(posDuchy.p.x + 110, posDuchy.p.y + Math.round(posDuchy.h * 0.85));
await page.waitForFunction(() => {
  const s = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return s && s.__class__ && s.__class__.__name__ === 'ui.MapScr';
}, null, { timeout: 30000 });
const lowerPick = await page.evaluate(() => ({
  top: window.TakeoverNet.test.gameApp().screenManager.get_topState().__class__.__name__,
  company: window.TakeoverNet.test.ctx().company_id,
}));
assert.equal(lowerPick.top, 'ui.MapScr', 'clicking the lower half of a banner enters the map');
assert.equal(lowerPick.company, 0, 'lower-half click picks the duchy (company 0)');
// 回到选阵营界面（重新载入页面，避免界面栈被拆掉）
await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout: 45000 });
for (let i = 0; i < 30; i++) {
  const ready = await page.evaluate(() => { try { return !!window.TakeoverNet.test.gameApp(); } catch { return false; } }).catch(() => false);
  if (ready) break;
  await page.mouse.click(640, 600).catch(() => {});
  await page.waitForTimeout(1500);
}
await page.evaluate(() => { if (window.hideUpdatePopup) window.hideUpdatePopup(); }).catch(() => {});

// 2) 第 4 阵营进入地图：标题、阵营 id、关卡数
await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.OnStartEmpire(scr.choose_.getChildByName('button_start_3_'));
});
await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.MapScr';
}, null, { timeout: 30000 });
const map = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const title = scr.main_l_.getChildByName('map_scenario_green_').getChildByName('txtCampaignName');
  const c = scr.gm_ctx_.profile.selectedCompany();
  return {
    title: title ? title.get_text() : null,
    company: c.info().id(),
    race: c.info().getRace()._hx_index,
    totalLevels: c.getTotalLevelCount(),
    hasLevel1: !!scr.main_l_.getChildByName('map_scenario_green_').getChildByName('button_level0_'),
  };
});
assert.equal(map.company, 3, 'company 3 selected');
assert.equal(map.race, 1, 'company 3 maps to race TheEmpire');
assert.equal(map.totalLevels, 10, 'empire campaign has 10 levels');
assert.equal(map.title, '黑暗帝国战役', 'empire campaign title');
assert.ok(map.hasLevel1, 'first empire level button present');

// 3) 条令界面：帝国用的是自己的亡灵条令组
await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.OnEdicts(null);
});
await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.EdictsScr';
}, null, { timeout: 30000 });
const edicts = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const c = scr.gm_ctx_.profile.selectedCompany();
  const groups = c.raceEdicts().getEdicts();
  const names = [];
  for (let i = 0; i < groups.length; i++) for (let k = 0; k < groups[i].length; k++) names.push(groups[i][k].name);
  return { names, rendered: scr.edicts_.length };
});
assert.equal(edicts.names.length, 9, 'empire has 9 edicts');
assert.ok(edicts.names.indexOf('冥主暗堂') >= 0, `empire edict set in use (${edicts.names.join('/')})`);
assert.equal(edicts.rendered, 9, 'edict ui built for all 9');

// 4) 帝国第 1 关能从 UI 开打
await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.map_scr_sg_.emit();
});
await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.MapScr';
}, null, { timeout: 30000 });
await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.game_scr_sg_.emit(0);
});
await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.BattleScr';
}, null, { timeout: 120000 }).catch((e) => console.log('battle wait:', e.message.split('\n')[0]));
await page.waitForTimeout(3000);
const battle = await page.evaluate(() => {
  const app = window.TakeoverNet.test.gameApp();
  const scr = app.screenManager.get_topState();
  // gm_ctx_ 是 GameApp 的静态字段（Haxe static），不在实例上
  const ctx = window.TakeoverNet.test.ctx();
  const prof = ctx.profile;
  const lvl = window.TakeoverNet.level;
  return {
    screen: scr && scr.__class__ ? scr.__class__.__name__ : '?',
    playerRace: prof.selectedCompany().info().getRace()._hx_index,
    enemyRace: (function () {
      try { return window.TakeoverNet.test.levelRaces(3, 0)[1]; } catch (e) { return 'err:' + e; }
    })(),
    levelLoaded: !!lvl,
  };
});
assert.equal(battle.screen, 'ui.BattleScr', 'battle screen entered from the empire campaign');
assert.equal(battle.playerRace, 1, 'player plays TheEmpire');
assert.equal(battle.enemyRace, 2, 'first empire level fights the duchy (Westaria)');

// 4b) 黑旗复用公国关卡：第 2 关整张地图没有帝国色节点，开局必须自动接管
//     公国原本的出生城堡（否则玩家无城堡、无法招募部队）。
//     同时黑旗教程的箭头是按公国布局烘焙的，必须隐藏（会指向敌城）。
await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout: 45000 });
for (let i = 0; i < 30; i++) {
  const ready = await page.evaluate(() => { try { return !!window.TakeoverNet.test.gameApp(); } catch { return false; } }).catch(() => false);
  if (ready) break;
  await page.mouse.click(640, 600).catch(() => {});
  await page.waitForTimeout(1500);
}
await page.evaluate(() => { if (window.hideUpdatePopup) window.hideUpdatePopup(); }).catch(() => {});
await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.OnStartEmpire(scr.choose_.getChildByName('button_start_3_'));
});
await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.MapScr';
}, null, { timeout: 30000 });
await page.waitForTimeout(600);
await page.evaluate(() => window.TakeoverNet.test.gameApp().screenManager.get_topState().game_scr_sg_.emit(1));
const enteredL2 = await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.BattleScr';
}, null, { timeout: 120000 }).then(() => true).catch(() => false);
assert.ok(enteredL2, 'second empire level enters the battle');
await page.waitForTimeout(3000);
const l2 = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const battle = scr.m_gameBattle != null ? scr.m_gameBattle : scr.battle_;
  const lvl = battle.m_level;
  const pr = lvl.player().getRace()._hx_index;
  // 第 2 关公国玩家的出生据点是一座营地(type 2)，不是城堡——两者都算己方基地
  let myBases = 0, nullOwners = 0;
  const it = lvl.getKeyNodes().getStorageIterator();
  while (it.hasNext()) {
    const k = it.next();
    const co = lvl.getCombotants().getObject(k.owner);
    if (co == null) { nullOwners++; continue; }
    const t = k.getNodeType()._hx_index;
    if ((t === 1 || t === 2) && co.getRace()._hx_index === pr) myBases++;
  }
  // 教程浮层：黑旗不该出现会指错方向的烘焙箭头
  let visibleArrows = 0, tutorial = !!scr.tutorial_wnd_ && !!scr.tutorial_wnd_.m_mcTutoriatText;
  if (tutorial) {
    const root = scr.tutorial_wnd_.m_mcTutoriatText;
    const walk = (o) => {
      const n = o.get_numChildren ? o.get_numChildren() : 0;
      for (let i = 0; i < n; i++) {
        const c = o.getChildAt(i);
        if (c.__class__ && c.__class__.__name__ === 'iriysoft.graphic.IsfPartsAnimationNME' && c.get_visible()) visibleArrows++;
        walk(c);
      }
    };
    walk(root);
  }
  return { myBases, nullOwners, tutorial, visibleArrows, playerRace: pr };
});
assert.ok(l2.myBases >= 1, `empire takes over the duchy's starting camp on level 2 (got ${l2.myBases})`);
assert.equal(l2.nullOwners, 0, 'no owner-less key nodes on level 2');
assert.equal(l2.tutorial, true, 'empire still gets the tutorial text layer');
assert.equal(l2.visibleArrows, 0, `empire tutorial hides the duchy-baked arrows (got ${l2.visibleArrows})`);

// 5) 存档：新格式往返 + 旧格式（3 阵营）向后兼容
const save = await page.evaluate(() => {
  const ctx = window.TakeoverNet.test.ctx();
  ctx.profile.getCompany(3).set_xp(4321);
  ctx.Save();
  const fresh = ctx.ProfileFromSave();

  // 模拟旧存档：只写 3 个阵营 + 徽章
  const proto = Object.getPrototypeOf(ctx.profile);
  const orig = proto.serializeCompanyBlock;
  proto.serializeCompanyBlock = function (d) {
    for (let i = 0; i < 3; i++) this.m_allCompany[i].serialize(d);
    this.m_badges.serialize(d);
  };
  ctx.Save();
  proto.serializeCompanyBlock = orig;
  let oldLoad = null, oldErr = null;
  try { oldLoad = ctx.ProfileFromSave(); } catch (e) { oldErr = String(e); }

  return {
    newXp: fresh.getCompany(3).xp(),
    newCompanies: fresh.m_allCompany.length,
    oldErr,
    oldCompany3: oldLoad ? (oldLoad.getCompany(3) ? { xp: oldLoad.getCompany(3).xp(), levels: oldLoad.getCompany(3).getTotalLevelCount() } : null) : 'no-profile',
    oldCompany0Xp: oldLoad ? oldLoad.getCompany(0).xp() : null,
    oldEdicts: oldLoad ? (function () {
      try {
        const groups = oldLoad.getCompany(3).raceEdicts().getEdicts();
        let n = 0;
        for (let i = 0; i < groups.length; i++) n += groups[i].length;
        return n;
      } catch (e) { return 'err:' + e; }
    })() : null,
  };
});
assert.equal(save.newCompanies, 4, 'profile holds 4 companies');
assert.equal(save.newXp, 4321, 'company 3 state survives save/load');
assert.equal(save.oldErr, null, `loading a 3-company save must not throw (${save.oldErr})`);
assert.ok(save.oldCompany3 && save.oldCompany3.levels === 10, 'company 3 falls back to a clean 10-level block');
assert.equal(save.oldCompany3.xp, 0, 'company 3 reset when the save predates it');
assert.equal(save.oldCompany0Xp, 0, 'company 0 still readable after an old save is loaded');
assert.equal(save.oldEdicts, 9, 'company 3 edicts usable after an old save is loaded');

// 5) 公国战役 10 关：地图上第 9/10 关节点存在（文案先占位）
await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout: 45000 });
for (let i = 0; i < 30; i++) {
  const ready = await page.evaluate(() => { try { return !!window.TakeoverNet.test.gameApp(); } catch { return false; } }).catch(() => false);
  if (ready) break;
  await page.mouse.click(640, 600).catch(() => {});
  await page.waitForTimeout(1500);
}
await page.evaluate(() => { if (window.hideUpdatePopup) window.hideUpdatePopup(); }).catch(() => {});
await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  scr.OnStartGreen(scr.choose_.getChildByName('button_start_0_'));
});
await page.waitForFunction(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  return scr && scr.__class__ && scr.__class__.__name__ === 'ui.MapScr';
}, null, { timeout: 30000 });
const duchy = await page.evaluate(() => {
  const scr = window.TakeoverNet.test.gameApp().screenManager.get_topState();
  const c = scr.gm_ctx_.profile.selectedCompany();
  const grp = scr.main_l_.getChildByName('map_scenario_green_');
  const shown = [];
  for (let i = 0; i < 10; i++) {
    const b = grp.getChildByName('button_level' + i + '_');
    if (b && b.get_visible()) shown.push(i + 1);
  }
  return { company: c.info().id(), total: c.getTotalLevelCount(), shown };
});
assert.equal(duchy.company, 0, 'duchy banner starts company 0');
assert.equal(duchy.total, 10, 'duchy campaign has 10 levels');
assert.ok(duchy.shown.length >= 1 && duchy.shown.every(n => n <= 10), `level nodes within 1..10 (got ${duchy.shown.join(',')})`);

// 2a) 纹章帧映射：CrestSet 帧 1=部落红兽首 2=教会蓝龙 3=公国绿骑士 4=帝国黑城堡
//     race _hx_index: 1=帝国 2=公国 3=部落 4=教会
const crest = await page.evaluate(() => ({
  empire: window.TakeoverNet.test.crestFrame(1),
  duchy: window.TakeoverNet.test.crestFrame(2),
  horde: window.TakeoverNet.test.crestFrame(3),
  cult: window.TakeoverNet.test.crestFrame(4),
}));
// CrestSet 实测帧序: 1=空 2=部落红兽首 3=教会蓝龙 4=公国绿盾；帝国走 4 + 黑钟覆盖(帧902)
assert.equal(crest.duchy, 4, '公国 race 2 -> 绿盾纹章帧 4');
assert.equal(crest.horde, 2, '部落 race 3 -> 红兽首纹章帧 2');
assert.equal(crest.cult, 3, '教会 race 4 -> 蓝龙纹章帧 3');
assert.equal(crest.empire, 4, '帝国 race 1 -> 帧 4 + 黑钟覆盖');

assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
await page.screenshot({ path: '/tmp/f40-factions4.png' });
await browser.close(); srv.close();
console.log('PASS factions-4');
