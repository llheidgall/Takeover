// TakeoverNet bridge — injected by tools/inject-bridge.mjs into takeover.js,
// runs inside the Haxe IIFE after ApplicationMain.main(); all Haxe closure
// vars ($hxClasses, GameApp, ui_BattleScr, ...) are in scope here.

// Neutralize the 4399 portal ad SDK: its callbacks recurse infinitely outside
// the 4399 portal (stack overflow kills the render loop mid-match), and the
// game's h5api calls are unguarded in this build. Local play needs no ads.
window.h5api = (function () {
  var stub = { canPlayAd: function (cb) { try { cb && cb({ canPlayAd: false }); } catch (e) { } } };
  return new Proxy(stub, { get: function (t, k) { return k in t ? t[k] : function () { }; } });
})();

var HX = $hxClasses;
var TK = window.TakeoverNet = {
  active: false,
  matchConfig: null,
  level: null,
  battleScr: null,
  applyingRemote: false,
  hooks: { onCommand: null, onMissionOver: null, onBattleReady: null },
  test: {},
};

// ---- activation: countdown then deep-start the battle ----
TK.activate = function (cfg) {
  TK.matchConfig = cfg; TK.active = true; TK.ready = false;
  setTimeout(function () {
    try {
      if (TK.matchConfig !== cfg) return;
      var custom = cfg.levelId >= TK.CUSTOM_MAP_BASE;
      // The room's map supersedes a cached local definition with the same id.
      if (custom && cfg.mapDef) TK.test.registerCustomMap(cfg.mapDef, cfg.levelId);
      var campId, levelNum;
      if (custom) {
        var cdef = TK.customMaps[cfg.levelId];
        campId = cdef ? cdef.camp : 0;
        levelNum = cfg.levelId - TK.CUSTOM_MAP_BASE;
      } else {
        // levelId encodes campaign+mission (companyId*10 + levelNum, 0..29);
        // the chosen campaign dictates the combatants on BOTH pages — force the
        // same company selected before createPlayer so differing local saves
        // (race/upgrades) cannot desync the sims
        campId = Math.floor(cfg.levelId / 10);
        levelNum = cfg.levelId % 10;
      }
      cfg.companyId = campId;
      var prof = GameApp.gm_ctx_.profile;
      try { prof.setSelectedCompany(campId); } catch (e) { console.warn('[TakeoverNet] selectCompany failed', e); }
      // align company XP with the host BEFORE createPlayer (unit stats and
      // upgrade unlocks derive from it; different browser saves would desync)
      if (cfg.companyXp != null) TK.test.alignCompanyXp(cfg.companyXp);
      // a custom battle must not move the campaign's level pointer
      var savedCur = null;
      try { savedCur = prof.selectedCompany().curLevel(); } catch (e) { }
      GameApp.instance().CreateBattleScr(levelNum);
      if (custom && savedCur != null) { try { prof.selectedCompany().set_curLevel(savedCur); } catch (e) { } }
    } catch (e) { console.error('[TakeoverNet] deep start failed', e); TK.active = false; }
  }, cfg.startInMs || 3000);
};

// ---- no auto-pause during net matches: focusing the other browser fires a
// stage "deactivate", which GameApp turns into a pause screen ----
var origOnDeactivate = GameApp.prototype.OnDeactivate;
GameApp.prototype.OnDeactivate = function (e) {
  if (TK.active && TK.lockstep && TK.lockstep.inMatch) return;
  return origOnDeactivate.call(this, e);
};

// ---- patch 1: battle init (race mirror + lockAI + no tutorial) ----
var BattleScrProto = ui_BattleScr.prototype;
var origInitBattleBlock = BattleScrProto.initBattleBlock;

BattleScrProto.initBattleBlock = function () {
  if (!TK.active) { return origInitBattleBlock.call(this); }

  // battle-scoped description counters must start identical on both pages:
  // pages arrive with different battle histories (menu browsing, earlier
  // matches, the lobby's own level queries) and cross-page references —
  // owner labels in the state hash, command routing — key on these indices
  try {
    ['cmbtnt', 'ndcntnt', 'node', 'road', 'sqd'].forEach(function (k) { base_UniqueDescription.resetCounter(k); });
  } catch (e) { console.warn('[TakeoverNet] counter reset failed', e); }

  var batDef = new GameBattleDef();
  batDef.resManager = this.m_def.resManager;
  batDef.mouseDeveice = this.m_def.mouseDev;
  batDef.keyboardDevice = this.m_def.keyboardDev;
  // both clients must derive the combatants from the SAME company (race,
  // upgrades, spells) — the host's companyId travels in matchConfig; local
  // saves differ per browser and would desync unit stats
  var companyId = (TK.matchConfig && TK.matchConfig.companyId != null)
    ? TK.matchConfig.companyId
    : this.m_def.profile.selectedCompany().info().id();
  // custom map (levelId 100+): synthetic LevelInfo — base campaign's player
  // combatant, the map's chosen enemy race, levelUID routed by the parser hook
  var customDef = null;
  if (TK.matchConfig && TK.matchConfig.levelId >= TK.CUSTOM_MAP_BASE) {
    customDef = TK.customMaps[TK.matchConfig.levelId] || null;
  }
  var lvlInf = customDef ? TK.customLevelInfo(customDef) : data_LevelInfo.create(companyId, this.m_levelNum);
  batDef.levelNum = this.m_levelNum;
  batDef.levelUID = lvlInf.getLevelUID();
  var localPlayer = this.m_def.profile.selectedCompany().createPlayer(lvlInf);
  var enemies = lvlInf.createEnemyPlayers();
  // roster order is PAGE-INVARIANT: [campaign player, enemies...] — creation
  // order matches the cmbtnt#N description indices (reset at battle start),
  // so both pages agree on which combatant sits at every roster slot
  var roster = [localPlayer].concat(enemies);
  TK.levelRoster = roster;
  // seat assignment: seats[i] = 'p1' | 'p2' | 'cpu' for roster slot i; the
  // page hosting seat 'p1' (host) / 'p2' (guest) takes that combatant, cpu
  // seats stay AI-driven (see the updateCpuCombotantLogic patch below)
  var seats = TK.normalizeSeats(TK.matchConfig && TK.matchConfig.seats, roster.length);
  if (TK.matchConfig && TK.matchConfig.preview && customDef) seats = roster.map(function (_,i) { return i ? 'cpu' : 'p1'; });
  // this page's human seat: p<clientIndex+1> (join order, server-normalized);
  // team 1 without clientIndex = legacy 2-player guest
  var ci = (TK.matchConfig && TK.matchConfig.clientIndex != null)
    ? TK.matchConfig.clientIndex
    : ((TK.matchConfig && TK.matchConfig.team === 1) ? 1 : 0);
  var mySeat = 'p' + (ci + 1);
  var myIdx = seats.indexOf(mySeat);
  if (myIdx < 0) myIdx = 0;
  batDef.player = roster[myIdx];
  batDef.enemyPlayers = roster.filter(function (c, i) { return i !== myIdx; });
  batDef.refHintLayer = new hud_item_HintLayer();
  ui_BattleScr.game_panel_c_.addChild(batDef.refHintLayer.image());
  this.m_gameBattle = new GameBattle(batDef);
  this.m_gameBattle.signalUpdatedLevelStatistic().connect($bind(this, this.onUpdatedLevelStatistic));
  this.m_gameBattle.signalMissionOver().connect(function (stat) { TK._onMissionOver(stat); });
  ui_BattleScr.battle_c_.addChildAt(this.m_gameBattle.image(), 0);
  this.tutorial_wnd_ = null;                // no tutorial in net battles

  TK.battleScr = this;
  TK.level = this.m_gameBattle.m_level;
  TK.level.__roster = roster;             // page-invariant combatant order
  TK.level.lockAI = seats.indexOf('cpu') < 0;   // lock unless a seat is CPU-driven
  TK.cpuSeatIdx = seats.reduce(function (acc, s2, i) { if (s2 === 'cpu') acc.push(i); return acc; }, []);
  // the tutorial normally unlocks the player's spells; net battles skip the
  // tutorial, so unlock explicitly. A fresh profile only has some spell slots
  // unlocked (spells unlock via edicts), and a net match must NOT borrow the
  // other side's spells — that lets faction A cast faction B's spells/icons.
  // Rebuild the player's THREE spells from its OWN race instead.
  try {
    var spells = TK.level.player().getSpells();
    var own = TK.level.player();
    var ownList = battle_CombotantData.getSpellInfoList(own.getRace());
    if (ownList != null) {
      var ownSpells = [];
      for (var si = 0; si < 3; si++) {
        ownSpells.push(ownList[si] != null ? new battle_spell_SpellData(ownList[si], own.bonuses) : null);
      }
      if (ownSpells.filter(function (s) { return s != null; }).length) {
        spells = ownSpells;
        TK.level.player().__setSpells(spells);
      }
    }
    if (!spells || !spells.filter(function (s) { return s != null; }).length) {
      // 极少数没有法术的阵营（无主/土匪）：才退回另一边，保证至少能打
      var other = TK.level.m_def.enemyPlayers[0];
      var otherSpells = other && other.getSpells ? other.getSpells() : null;
      if (otherSpells && otherSpells.filter(function (s) { return s != null; }).length) {
        TK.level.player().__setSpells(otherSpells);
        spells = otherSpells;
      }
    }
    this.m_gameBattle.m_spells = spells;
    this.m_gameBattle.unlockAllSpell(true);
  } catch (e) { console.warn('[TakeoverNet] spell unlock failed', e); }
  // selection gate: ownership, on the instance (shadows whichever class in
  // the chain defines the race-based EDA gate)
  var lvlSelf = TK.level;
  var origASIEInstance = lvlSelf.activateSavedIconEvent;
  lvlSelf.activateSavedIconEvent = function (_squad) {
    if (this.m_savedTypeIconEvent === 0 && _squad != null) {
      try {
        if (this.checkPlayerControll(_squad.getOwner())) this.selectSquad(_squad);
      } catch (e) { }
      return;
    }
    return origASIEInstance.call(this, _squad);
  };
  // defensive: tutorial statics may linger from a same-session tutorial run
  try {
    hud_WindowContentManager.UNLOCK_VILAGE = true;
    hud_WindowContentManager.UNLOCK_MINE = true;
    hud_WindowContentManager.UNLOCK_OBELISK = true;
    hud_WindowContentManager.LOCK_UNIT_ABOVE = 999;
  } catch (e) { }
  // the "watch ad" boost button grants +150g/+70 mana LOCALLY — in net mode
  // it must be a relayed command or it desyncs the sims instantly
  if (!TK._boostWired) {
    TK._boostWired = true;
    var origOABI = GameBattle.prototype.onActionButtonID;
    GameBattle.prototype.onActionButtonID = function (_id) {
      if (TK.active && TK.lockstep.inMatch && _id === 3) {
        TK.lockstep.pendingLocal.push({ k: 'boost' });
        return;
      }
      return origOABI.call(this, _id);
    };
  }
  TK._wireCapture();
  // custom start ("自定义开局"): apply the relayed scenario identically on
  // both pages BEFORE the first sim update — gold/mana, key-node ownership
  // and starting squads; all resolutions are deterministic
  if (TK.matchConfig && TK.matchConfig.scenario) {
    try { TK.applyScenario(TK.level, TK.matchConfig.scenario); } catch (e) { console.warn('[TakeoverNet] scenario apply failed', e); }
  }
  TK.ready = true;
  if (TK.hooks.onBattleReady) TK.hooks.onBattleReady(TK.level);
};

// ---- custom start: scenario application ----
// side 0 = the level's own side (campaign player), side 1 = the level's first
// enemy; each page resolves them through its mirror position (team 0 plays
// side 0, team 1 plays side 1)
// seat config normalization: exactly one p1 and one p2, everything else cpu
TK.normalizeSeats = function (seats, rosterLen) {
  var out = [];
  var i;
  for (i = 0; i < rosterLen; i++) {
    var s2 = seats && seats[i];
    out.push((typeof s2 === 'string' && (s2 === 'cpu' || /^p[1-4]$/.test(s2))) ? s2 : 'cpu');
  }
  if (rosterLen < 2) return out;
  var p1 = out.indexOf('p1'), p2 = out.indexOf('p2');
  if (p1 < 0) { out[0] = 'p1'; p1 = 0; }
  if (p2 < 0) { for (i = 0; i < out.length; i++) { if (out[i] !== 'p1') { out[i] = 'p2'; break; } } }
  if (p1 === p2) { out[p2 === 0 ? 1 : 0] = 'p2'; }
  return out;
};

TK.scenarioSideCombatant = function (level, side) {
  if (level.__roster) return level.__roster[side] || null;   // roster order is page-invariant
  var team1 = TK.matchConfig && TK.matchConfig.team === 1;
  var own = level.m_def.player;
  var other = level.m_def.enemyPlayers[0];
  if (side === 0) return team1 ? other : own;
  if (side === 1) return team1 ? own : other;
  return null;
};

// CPU seats: the engine's strategic AI gated per roster slot. The iteration
// follows the page-invariant roster order (m_combotants registration order
// differs across mirrored pages and would scramble the sim's rng stream).
var origCpuLogic = level_LevelVisual.prototype.updateCpuCombotantLogic;
level_LevelVisual.prototype.updateCpuCombotantLogic = function (_timeElapsed) {
  if (TK.active && TK.lockstep.inMatch) {
    if (level_LevelVisual.mode.checkState(4)) return false;
    var cpu = TK.cpuSeatIdx || [];
    if (!cpu.length) return true;
    var roster = TK.levelRoster || [];
    for (var i = 0; i < roster.length; i++) {
      if (cpu.indexOf(i) < 0) continue;
      var c = roster[i];
      this.tryGoAttack(c);
      if (this.lockEconomic == false) this.processEconomicLogic(c);
      if (c.getFreeUpkeep() > 0 && c.getGold() >= 180) this.tryBuyArmy(c);
      this.tryCastSpell(c, _timeElapsed);
      this.tryCastUltimateSpell(c);
    }
    return true;
  }
  return origCpuLogic.call(this, _timeElapsed);
};

TK.applyScenario = function (level, sc) {
  var sidesC = [TK.scenarioSideCombatant(level, 0), TK.scenarioSideCombatant(level, 1)];
  // 1) starting resources (direct setters: no mission-stat bookkeeping)
  for (var i = 0; i < 2; i++) {
    var c = sidesC[i];
    if (!c) continue;
    if (sc.gold && sc.gold[i] != null) c.__setGold(Math.max(0, Math.round(sc.gold[i])));
    if (sc.mana && sc.mana[i] != null) c.__setMana(Math.max(0, Math.round(sc.mana[i])));
  }
  // 2) key-node ownership overrides, in sorted order for cross-page parity
  var nodeIds = (sc.nodes || []).map(function (n) { return n && n.id; }).filter(Boolean).sort();
  for (var j = 0; j < nodeIds.length; j++) {
    var spec = (sc.nodes || []).filter(function (n) { return n && n.id === nodeIds[j]; })[0];
    var kn = TK.keyNodeById ? TK.keyNodeById.get(spec.id) : null;
    var owner = TK.scenarioSideCombatant(level, spec.owner);
    if (kn && owner && kn.owner && !owner.description.compare(kn.owner)) {
      level.captureNode(owner.description, kn);
    }
  }
  // 3) starting squads (free spawns: no gold deducted), relay order
  for (var m = 0; m < (sc.squads || []).length; m++) {
    var sp = sc.squads[m];
    var kn3 = TK.keyNodeById ? TK.keyNodeById.get(sp.node) : null;
    var own3 = TK.scenarioSideCombatant(level, sp.owner);
    if (!kn3 || !own3) continue;
    var ut = window.__TK_GAME.CombatUnitData.getUnitTypeByID(sp.unit | 0);
    var stat = own3.getArmyStateByType(ut);
    if (!stat) continue;
    var n = Math.max(1, Math.min(5, sp.n | 0 || 1));
    for (var u = 0; u < n; u++) {
      var fsq = level.createFSquad(own3.description, stat, own3.createArmyStatBonus(stat));
      level.registryNewSquad(fsq);
      level.enableIconEventForSquad(fsq);
      fsq.forceMoveToKeyNode(kn3);
      fsq.addXP(battle_squad_UnitSet.getLevelXP(kn3.getLevel()));
      level.m_guiMustUpdate = true;
    }
  }
};

TK._onMissionOver = function (stat) {
  if (!TK.active || !TK.level) return;
  var win = TK.level.getMissionStat().missionOverStatus === battle_stat_MissionStats.MISSION_COMPLETE;
  if (TK.hooks.onMissionOver) TK.hooks.onMissionOver(win);
  TK.active = false;
};

// skip tutorials while a net battle is being set up
var origSkipTutorial = GameBattle.SkipTutorial;
GameBattle.SkipTutorial = function (uid) { return TK.active ? true : origSkipTutorial(uid); };

// in net mode, the screen's own onMissionOver must not write campaign progress
var origOnMissionOver = BattleScrProto.onMissionOver;
BattleScrProto.onMissionOver = function (stat) {
  if (TK.active) return;
  return origOnMissionOver.call(this, stat);
};

// ---- custom maps (自定义地图): synthetic node/edge graphs over existing terrain ----
// levelId >= 100 routes here: terrain art comes from the base level's land
// movie, the road graph from the mapDef's synthetic markers. Marker naming
// mirrors the embedded data: nodes "l<loc>nd_<id3>", edges "ed_<a>_<b>",
// building class names decide type and faction.
TK.CUSTOM_MAP_BASE = 100;
TK.customMaps = {};
TK.__RACE = { EMPIRE: 1, WESTARIA: 2, KHAGANATE: 3, CULT: 4 };          // _hx_index
TK.__RACE_NAME = { 1: '瑞瓦迪斯帝国', 2: '西利亚公国', 3: '卡瑞米森部落', 4: '艾斯得雷教会' };
TK.__COLOR_SUFFIX = { 1: 'Purple', 2: 'Green', 3: 'Red', 4: 'Blue' };   // race -> marker color
TK.__RACE_OF_COLOR = { purple: 1, green: 2, red: 3, blue: 4 };
TK.__COLOR_OF_RACE = { 1: 'purple', 2: 'green', 3: 'red', 4: 'blue' };
TK.__NODE_TYPE = { empty: 'EmptyNodeClass', chest: 'NodeChestClass', build: 'NodeBuildHereClass', ogre: 'NodeDefenderOgreClass',
  camp: 'NodeCamp', castle: 'NodeCastle', tower: 'NodeMageTower', town: 'NodeTown' };

TK.campaignRace = function (camp) {
  return [TK.__RACE.WESTARIA, TK.__RACE.KHAGANATE, TK.__RACE.CULT, TK.__RACE.EMPIRE][camp | 0] || TK.__RACE.WESTARIA;
};
TK.mapRoster = function (def) {
  var roster = [TK.campaignRace(def.camp)];
  [1, 2, 3, 4].forEach(function (race) {
    if (race !== roster[0] && (def.nodes || []).some(function (n) {
      return /^(camp|castle|tower|town)$/.test(n.type) && TK.__RACE_OF_COLOR[n.color] === race;
    })) roster.push(race);
  });
  if (roster.length < 2 && def.enemyRace && def.enemyRace !== roster[0]) roster.push(def.enemyRace);
  return roster;
};
// Read the same terrain geometry as the battle, without starting a preview.
TK.test.mapBlueprint = function (level) {
  if (!Number.isInteger(level) || level < 1 || level > 30) return null;
  var raw = Hlp.FindInBattleData('Level' + level + 'Class');
  var markers = Hlp.FindInBattleData('Level' + level + 'GraphMarkersClass');
  if (!raw || !markers) return null;
  var tiles = [], bases = [];
  raw.childs.forEach(function (layer) {
    if (!/^mcArea\d+$/.test(layer.name)) return;
    layer.childs.forEach(function (tile) {
      if (tile.class_name !== 'Tile') return;
      tiles.push([layer.matrix_tx + tile.matrix_tx, layer.matrix_ty + tile.matrix_ty,
        Math.abs(tile.matrix_a), Math.abs(tile.matrix_d), +layer.name.slice(6)]);
    });
  });
  markers.childs.forEach(function (marker) {
    if (!/^Node(Castle|Town|Camp|MageTower)/.test(marker.class_name)) return;
    bases.push({ x:Math.round(marker.matrix_tx), y:Math.round(marker.matrix_ty), loc:parseInt(marker.name.slice(1),10) });
  });
  return { tiles:tiles, bases:bases };
};


TK.test.registerCustomMap = function (def, roomId) {
  if (!def || typeof def !== 'object') throw new Error('bad mapDef');
  def = JSON.parse(JSON.stringify(def));
  if (roomId != null) def.id = roomId;
  else {
    if (def.id == null) def.id = TK.CUSTOM_MAP_BASE;
    while (TK.customMaps[def.id] != null) def.id++;
  }
  def.baseLevel = Math.max(1, Math.min(30, (def.baseLevel | 0) || 19));
  def.camp = def.camp != null ? (def.camp | 0) : Math.floor((def.baseLevel - 1) / 10);
  def.enemyRace = def.enemyRace != null ? (def.enemyRace | 0) : TK.__RACE.KHAGANATE;
  var enemyColor = TK.__COLOR_OF_RACE[def.enemyRace] || 'red';
  def.nodes = (def.nodes || []).map(function (n, i) {
    // every marker color maps to a roster faction — the roster below grows to
    // cover whichever colors the map uses (multi-faction melee)
    var color = TK.__RACE_OF_COLOR[n.color] != null ? n.color : enemyColor;
    var id = +n.id > 0 ? +n.id : (i + 1) * 10;
    if (!Number.isInteger(id) || id > 999) throw new Error('地图节点编号无效');
    return { id: String(id).padStart(3,'0'), x: +n.x || 0, y: +n.y || 0,
      type: TK.__NODE_TYPE[n.type] != null ? n.type : 'empty', color: color, loc: n.loc == null ? 1 : (n.loc | 0) };
  });
  // roster: race per faction — the campaign side first, then every further
  // node color in fixed order (deterministic across pages)
  def.roster = TK.mapRoster(def);
  // Both the numeric editor ids and older string endpoints reference
  // the parser's three-digit marker ids. Never truncate an id into a collision.
  var ids = new Set(def.nodes.map(function (n) { return n.id; }));
  if (ids.size !== def.nodes.length) throw new Error('地图节点编号重复');
  var seen = new Set(), edges = [];
  (def.edges || []).forEach(function (e) {
    if (!Array.isArray(e) || e.length !== 2) return;
    var a = String(+e[0]).padStart(3, '0'), b = String(+e[1]).padStart(3, '0');
    var key = a < b ? a + '-' + b : b + '-' + a;
    if (a === b || !ids.has(a) || !ids.has(b) || seen.has(key)) return;
    seen.add(key);
    edges.push([a,b]);
  });
  def.edges = edges;
  TK.customMaps[def.id] = def;
  return def.id;
};

TK.customMarkerContainer = function (def) {
  var kids = [];
  // the parser branches poke at display-list methods (the ogre-sentry branch
  // calls get_x()/get_y() directly, node placement goes through
  // localToGlobal), so the synthetic markers implement the whole surface
  var mk = function (name, cls, x, y) {
    return { get_name: function () { return name; },
      userData: { ui_creator_class_name_: cls },
      get_x: function () { return x; }, get_y: function () { return y; },
      set_x: function (v) { x = v; }, set_y: function (v) { y = v; },
      localToGlobal: function () { return { x: x, y: y }; } };
  };
  // The editor writes loc:1 for every marker. Each capturable stronghold
  // needs its own logical territory, even when the terrain has fewer layers.
  var bases = def.nodes.filter(function (n) { return /^(camp|castle|tower|town)$/.test(n.type); });
  function territory(x, y, loc, color) {
    var best = 0, score = Infinity;
    bases.forEach(function (base, i) {
      // Preserve explicit links. Break ambiguous ties by color, distance,
      // then map order so every client picks the same owner.
      var rank = (base.loc === loc ? 0 : 2) + (color && base.color !== color ? 1 : 0);
      var d = rank * 1e9 + (base.x - x) ** 2 + (base.y - y) ** 2;
      if (d < score) { score = d; best = i; }
    });
    return best;
  }
  var terrain = [], original = origFromLevelsC('Level' + def.baseLevel + 'GraphMarkersClass');
  for (var j = 0; j < original.get_numChildren(); j++) {
    var marker = original.getChildAt(j);
    if (!level_FKeyNodeContentView.checkIsKeyNodeMarker(marker)) continue;
    var p = level_LevelVisual.getPosition(marker);
    var id = parseInt(marker.get_name().slice(1), 10);
    terrain[id] = territory(p.x, p.y / 2, id);
  }
  def.nodes.forEach(function (n) {
    var cls = TK.__NODE_TYPE[n.type] || TK.__NODE_TYPE.empty;
    if (/^(NodeCamp|NodeCastle|NodeMageTower|NodeTown)$/.test(cls)) {
      cls += (TK.__COLOR_SUFFIX[TK.__RACE_OF_COLOR[n.color]] || 'Red') + 'Class';
    }
    var area = bases.indexOf(n);
    if (area < 0) area = territory(n.x, n.y, n.loc, n.color);
    var marker = mk('l' + ('0' + area).slice(-2) + 'nd_' + n.id, cls, n.x, n.y);
    marker.territory = area;
    kids.push(marker);
  });
  (def.edges || []).forEach(function (e) {
    kids.push(mk('ed_' + e[0] + '_' + e[1], 'Edge', 0, 0));
  });
  return {
    terrainSources: terrain,
    get_numChildren: function () { return kids.length; },
    getChildAt: function (i) { return kids[i]; },
  };
};

var origFromLevelsC = Hlp.FromLevelsC;
Hlp.FromLevelsC = function (name) {
  var m = /^Level(\d+)(GraphMarkers)?Class$/.exec(String(name));
  if (m) {
    var def = TK.customMaps[+m[1]];
    if (def) {
      if (m[2]) return TK.customMarkerContainer(def);
      return origFromLevelsC('Level' + def.baseLevel + 'Class');   // base terrain art
    }
  }
  return origFromLevelsC(name);
};

// custom LevelInfo shim: the battle init only needs companyId/levelNum/
// getLevelUID/getMissionCaption/createEnemyPlayers — the enemy roster is a
// single combatant of the map's chosen race
TK.customLevelInfo = function (def) {
  var lvlInf = {
    m_companyId: def.camp,
    m_levelNum: 0,
    companyId: function () { return this.m_companyId; },
    levelNum: function () { return this.m_levelNum; },
    getLevelUID: function () { return def.id; },
    getMissionCaption: function () { return def.name || '自定义地图'; },
  };
  lvlInf.createEnemyPlayers = function () {
    var out = [], self = this;
    var roster = def.roster && def.roster.length > 1 ? def.roster.slice(1) : [def.enemyRace];
    roster.forEach(function (rIdx) {
      var race = null, k;
      for (k in battle_CombotantRace) {
        var e = battle_CombotantRace[k];
        if (e && e._hx_index === rIdx) race = e;
      }
      if (race == null) race = battle_CombotantRace.TheKhaganate;
      out.push(data_LevelInfo.prototype.createCombotantByRace.call(self, race, 0, 0));
    });
    return out;
  };
  return lvlInf;
};

// ---- probe API for E2E tests ----
TK.test.nodeOwners = function () {
  var out = [], it = TK.level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) {
    var kn = it.next();
    out.push({ owner: TK.descKey(kn.owner), hp: kn.getHP() });
  }
  return out;
};
TK.test.playerRaceIdx = function () { return TK.level.player().getRace()._hx_index; };
TK.test.enemyRaceIdx = function () { return TK.level.m_def.enemyPlayers[0].getRace()._hx_index; };
TK.test.gameApp = function () { return GameApp.instance(); };
// 节点在画布上的全局坐标（E2E 里点按钮用）
TK.test.globalPos = function (node) {
  var p = node.localToGlobal(new openfl_geom_Point(0, 0));
  return { x: Math.round(p.x), y: Math.round(p.y) };
};
// GameApp.gm_ctx_ is a Haxe static (not on the instance), so expose it directly
TK.test.ctx = function () { return GameApp.gm_ctx_; };
// [campaign race index, first enemy race index] of a campaign level, without
// needing a running battle (createEnemyPlayers burns the shared combatant
// counter, so restore it like getLevelSides does)
// 阵营纹章帧映射（CrestSet 动画帧）：race _hx_index -> 帧号
// Native crest order: duchy, horde, cult, empire.
TK.test.crestFrame = function (raceIdx) {
  return data_CompanyInfo.getCrestFrameNum({ _hx_index: raceIdx });
};
TK.test.levelRaces = function (cid, num) {
  var counters = base_UniqueDescription.m_allIndexCounters;
  var saved = counters ? counters.h['cmbtnt'] : undefined;
  var out = [data_CompanyInfo.create(cid).getRace()._hx_index, data_LevelInfo.create(cid, num).createEnemyPlayers()[0].getRace()._hx_index];
  if (counters) { if (saved === undefined) delete counters.h['cmbtnt']; else counters.h['cmbtnt'] = saved; }
  return out;
};
TK.test.drawCounts = function () {
  var L = TK.lockstep, out = {};
  if (L.drawCounts) L.drawCounts.forEach(function (v, k) { out[k] = v; });
  return out;
};
TK.test.hashLog = function () {
  var L = TK.lockstep, mine = [], remote = [];
  L.hashes.forEach(function (h, f) { mine.push([f, h]); });
  L.remoteHashes.forEach(function (h, f) { remote.push([f, h]); });
  mine.sort(function (a, b) { return a[0] - b[0]; });
  remote.sort(function (a, b) { return a[0] - b[0]; });
  return { mine: mine, remote: remote };
};
// the battle's faction roster for the lobby's seat editor: [{idx, name}] in
// roster order (slot 0 = the campaign's own side, 1.. = enemies)
TK.test.getLevelSeats = function (levelId) {
  var out = [];
  try {
    if (levelId >= TK.CUSTOM_MAP_BASE) {
      var d = TK.test.getCustomMapDef(levelId);
      if (d) {
        var roster = TK.mapRoster(d);
        roster.forEach(function (r, i) { out.push({ idx: i, race: r, name: TK.__RACE_NAME[r] || ('阵营' + i) }); });
      }
      return out;
    }
    var counters = base_UniqueDescription.m_allIndexCounters;
    var saved = counters ? counters.h['cmbtnt'] : undefined;
    var cid = Math.floor(levelId / 10), ln = levelId % 10;
    var li = data_LevelInfo.create(cid, ln);
    var races = [data_CompanyInfo.create(cid).getRace()];
    li.createEnemyPlayers().forEach(function (c) { races.push(c.getRace()); });
    if (counters) { if (saved === undefined) delete counters.h['cmbtnt']; else counters.h['cmbtnt'] = saved; }
    races.forEach(function (r, i) { out.push({ idx: i, race: r._hx_index, name: TK.__RACE_NAME[r._hx_index] || ('阵营' + i) }); });
  } catch (e) { }
  return out;
};

// full def of a custom map (registry first, then the editor's localStorage)
TK.test.getCustomMapDef = function (id) {
  if (TK.customMaps[id]) return JSON.parse(JSON.stringify(TK.customMaps[id]));
  var cm = JSON.parse(localStorage.getItem('tk-custom-maps') || '{}');
  if (cm[id]) return JSON.parse(JSON.stringify(cm[id]));
  return null;
};

// scenario editor: the level's key nodes with ownership mapped to scenario
// sides (0 = level's own side, 1 = its first enemy, -1 = third faction)
TK.test.getEditorNodes = function () {
  var out = [];
  if (!TK.level || !TK.keyNodeById) return out;
  var s0 = TK.scenarioSideCombatant(TK.level, 0);
  var s1 = TK.scenarioSideCombatant(TK.level, 1);
  var k0 = s0 ? TK.descKey(s0.description) : null;
  var k1 = s1 ? TK.descKey(s1.description) : null;
  TK.keyNodeById.forEach(function (kn, id) {
    var own = TK.descKey(kn.owner);
    out.push({ id: id, side: own === k0 ? 0 : (own === k1 ? 1 : -1) });
  });
  out.sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0); });
  return out;
};

// ---- patch 2: command capture / injection ----
// Capture ONLY at player-intent boundaries (window action dispatch, spell
// casts, squad move orders). Engine-internal calls (AI tryBuyArmy, spell
// effects calling sendToAttackFrom/sendSquadTo) must run natively on both
// pages — wrapping them used to create a relay feedback storm that ended in
// "Maximum call stack size exceeded".
window.__TK_GAME = {
  ArmyStat: battle_ArmyStat,
  SpellData: battle_spell_SpellData,
  CombatUnitData: battle_unit_CombatUnitData,
  Position: base_Position,
  SupplyBuildingType: level_SupplyBuildingType,
};

// nodeId strings live only inside LevelParser while parsing; capture them as nodes are added.
TK._parserNodes = new Map();
(function () {
  var origAddNode = level_LevelParser.prototype.addNode;
  level_LevelParser.prototype.addNode = function (marker) {
    var r = origAddNode.call(this, marker);
    try {
      var name = marker.get_name();
      var p = name.indexOf('_');
      var nodeId = name.substring(p + 1, name.length);
      var node = this.m_nodes.h[nodeId] || (this.m_nodes.getReserved && this.m_nodes.getReserved(nodeId));
      if (node) TK._parserNodes.set(nodeId, node);
    } catch (e) { }
    return r;
  };
})();

TK.keyNodeById = null;
TK.nodeIdByKeyNode = null;
TK.nodeIdByDescKey = null;

TK._buildNodeMaps = function () {
  TK.keyNodeById = new Map();
  TK.nodeIdByKeyNode = new Map();
  TK.nodeIdByDescKey = new Map();
  var descToId = new Map();
  TK._parserNodes.forEach(function (node, id) { descToId.set(node.description, id); });
  var it = TK.level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) {
    var kn = it.next();
    var id = descToId.get(kn.nodeDescription);
    if (id != null) {
      TK.keyNodeById.set(id, kn);
      TK.nodeIdByKeyNode.set(kn, id);
      TK.nodeIdByDescKey.set(TK.descKey(kn.nodeDescription), id);
    }
  }
};

TK.descKey = function (desc) {
  if (desc == null) return null;
  try { return desc.m_key + '#' + desc.m_index; } catch (e) { return String(desc); }
};

// resolve a clicked NodeContent / BuildPlace to a stable wire id. KeyNodes use
// the parser-node id map; other contents (build places) carry their own
// nodeDescription string, which is parser-derived and identical on both pages.
TK.nodeIdOfContent = function (content) {
  if (!content) return null;
  try {
    var desc = content.nodeDescription != null ? content.nodeDescription : content.description;
    var key = TK.descKey(desc);
    if (key == null) return null;
    if (TK.nodeIdByDescKey) {
      var id = TK.nodeIdByDescKey.get(key);
      if (id != null) return id;
    }
    return key;                        // parser-stable descriptor (build places etc.)
  } catch (e) { }
  return TK.nodeIdByKeyNode.get(content) != null ? TK.nodeIdByKeyNode.get(content) : null;
};

TK._pt = function (p) {
  try {
    var x = p.x != null ? p.x : p.get_x();
    var y = p.y != null ? p.y : p.get_y();
    return { x: x, y: y };
  } catch (e) { return { x: 0, y: 0 }; }
};

TK._squadId = function (sq) {
  try { if (sq.getDescription != null) return sq.getDescription(); } catch (e) { }
  try { if (sq.get_description != null) return sq.get_description(); } catch (e) { }
  try { if (sq.description != null) return sq.description; } catch (e) { }
  try { if (sq.m_description != null) return sq.m_description; } catch (e) { }
  return null;
};

TK._armyName = function (stat) {
  var A = window.__TK_GAME.ArmyStat;
  for (var k in A) if (A[k] === stat) return k;
  return null;
};

TK._origLevelFns = {};
TK._wireCapture = function () {
  TK._buildNodeMaps();
  if (TK._captureWired) return;             // wrappers read TK dynamically; wire once per page
  TK._captureWired = true;

  function wrap(proto, name, handler) {
    var orig = proto[name];
    TK._origLevelFns[name] = orig;
    proto[name] = function () {
      return handler(this, orig, Array.prototype.slice.call(arguments));
    };
  }

  // player spells + ultimate: no engine-internal callers (AI is locked)
  wrap(level_Level.prototype, 'castSpell', function (self, orig, a) {
    var sd = a[0], c = a[1];
    var cmd = (!TK.applyingRemote && TK.active && TK.level && sd && c === TK.level.player())
      ? { k: 'spell', id: sd.id, x: sd.position.x, y: sd.position.y } : null;
    if (cmd && TK.lockstep.inMatch) { TK.lockstep.pendingLocal.push(cmd); return; }
    var r = orig.apply(self, a);
    if (r === false) { return r; }            // 施放未成立（费用不足/非法目标），不上报指令
    if (cmd && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
    return r;
  });
  wrap(level_Level.prototype, 'castUltimateSpell', function (self, orig, a) {
    var cmd = (!TK.applyingRemote && TK.active && TK.level && a[0] === TK.level.player()) ? { k: 'ult' } : null;
    if (cmd && TK.lockstep.inMatch) { TK.lockstep.pendingLocal.push(cmd); return; }
    var r = orig.apply(self, a);
    if (cmd && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
    return r;
  });

  // player squad moves: sendSquadTo is also used by spell effects (they send a
  // squad to its own position) — filter those out so they run natively on both
  // pages instead of being relayed as "player commands". Moves of squads the
  // local player does not own are neutralized deterministically: each player
  // can only command their own army.
  wrap(level_Level.prototype, 'sendSquadTo', function (self, orig, a) {
    var sq = a[0], pos = a[1];
    var internal = false;
    try {
      var own = TK._pt(sq.getMainUnit().getPosition());
      var t = TK._pt(pos);
      internal = Math.abs(own.x - t.x) < 0.5 && Math.abs(own.y - t.y) < 0.5;
    } catch (e) { }
    var mine = false;
    try { mine = TK.descKey(sq.getOwner()) === TK.descKey(TK.level.player().description); } catch (e) { }
    if (!internal && !mine && TK.active && TK.lockstep.inMatch) {
      if (TK.hooks.onCaptureDebug) TK.hooks.onCaptureDebug('blocked move of foreign squad ' + TK._squadId(sq));
      return true;                                // deterministic no-op on every page
    }
    var cmd = (!TK.applyingRemote && TK.active && TK.level && !internal && sq && pos)
      ? { k: 'move', squad: TK._squadId(sq), x0: own.x, y0: own.y, x: TK._pt(pos).x, y: TK._pt(pos).y } : null;
    if (cmd && cmd.squad != null && TK.lockstep.inMatch) { TK.lockstep.pendingLocal.push(cmd); return true; }
    var r = orig.apply(self, a);
    if (cmd && cmd.squad != null && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
    return r;
  });

  // multi-squad staggered move: engine reads transient UI selection state that
  // no longer exists two ticks later — neutralize for determinism (MVP: the
  // primarily selected squad still moves via sendSquadTo)
  wrap(level_Level.prototype, 'sendOurSquadTo', function (self, orig, a) {
    if (TK.active && TK.lockstep.inMatch) return;
    return orig.apply(self, a);
  });

  // unit purchase ALSO happens through a direct card path that calls
  // level.buyUnit without the window manager — capture there too. Engine
  // callers (AI tryBuyArmy, tutorial) never run in net battles, so any
  // unguarded call is player intent.
  wrap(level_LevelVisual.prototype, 'buyUnit', function (self, orig, a) {
    var stat = a[0], kn = a[1];
    var cmd = (!TK.applyingRemote && TK.active && TK.level && stat && kn)
      ? { k: 'buy', unit: TK._armyName(stat), node: TK.nodeIdOfContent(kn) } : null;
    if (cmd && cmd.unit && TK.lockstep.inMatch) {
      if (TK.hooks.onCaptureDebug) TK.hooks.onCaptureDebug('capture buyUnit ' + JSON.stringify(cmd));
      TK.lockstep.pendingLocal.push(cmd);
      return;
    }
    var r = orig.apply(self, a);
    if (cmd && cmd.unit && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
    return r;
  });
  wrap(level_LevelVisual.prototype, 'buildSupplyBuilding', function (self, orig, a) {
    var cmd = (!TK.applyingRemote && TK.active && TK.level && a[0] && a[1] != null)
      ? { k: 'build', node: TK.nodeIdOfContent(a[0]), type: a[1] } : null;
    if (cmd && cmd.node != null && TK.lockstep.inMatch) {
      if (TK.hooks.onCaptureDebug) TK.hooks.onCaptureDebug('capture build ' + JSON.stringify(cmd));
      TK.lockstep.pendingLocal.push(cmd);
      return;
    }
    var r = orig.apply(self, a);
    if (cmd && cmd.node != null && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
    return r;
  });

  // node-window player actions. Cards dispatch EITHER via saveAction→apllyAction
  // OR directly to these manager methods — wrapping the manager methods covers
  // both paths at one boundary. Deferred commands close the window (the player
  // sees the same dismiss as a native buy). Every command is stamped with the
  // node the open window belongs to (buyUnit/build/upgrade all need it).
  var WCM = hud_WindowContentManager.prototype;
  function wrapWindowAction(proto, name, encode) {
    var orig = proto[name];
    proto[name] = function () {
      if (!TK.active || !TK.lockstep.inMatch || TK.applyingRemote) return orig.apply(this, arguments);
      var id = TK.nodeIdOfContent(this.m_curWindow && this.m_curWindow.nodeContent);
      if (id == null) { this.removeCurrentWindow(); return; }   // deterministic no-op
      var cmd = encode(Array.prototype.slice.call(arguments));
      if (!cmd) { this.removeCurrentWindow(); return; }
      cmd.node = id;
      if (TK.hooks.onCaptureDebug) TK.hooks.onCaptureDebug('capture ' + name + ' ' + JSON.stringify(cmd));
      TK.lockstep.pendingLocal.push(cmd);
      this.removeCurrentWindow();
    };
  }
  wrapWindowAction(WCM, 'buyUnit', a => ({ k: 'buy', unitId: a[0] }));
  // the supply type arrives as a Haxe enum object — normalize to its index so
  // it survives the JSON relay; commands.js maps it back to the real constant
  wrapWindowAction(WCM, 'buySupplyBuilding', a => ({
    k: 'build', type: (a[0] != null && a[0]._hx_index != null) ? a[0]._hx_index : a[0],
  }));
  wrapWindowAction(WCM, 'upgradeKeyNode', () => ({ k: 'upgrade' }));
};

TK.applyCommand = function (cmd) {
  if (!TK.level || !TK.active) return;
  TK.applyingRemote = true;
  try { window.TKCmd.apply(TK.level, cmd, 'remote'); }
  finally { TK.applyingRemote = false; }
};

// ---- patch 3: fixed-tick lockstep driving + seeded rng + state hash ----
var TK_TICK = 0.05, TK_HASH_EVERY = 40;

TK._mulberry32 = function (a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
};
TK._fnv1a = function (s) {
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
};

// Mirror-invariant state digest: every part is labeled by an identity that is
// the same on both clients (a combatant's race/description, a node's id), and
// parts are sorted — so mirrored clients (team 0 vs team 1) hash identically.
TK.stateHashParts = function () {
  var nodes = [];
  var it = TK.level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) {
    var kn = it.next();
    nodes.push(kn.getHP() + ':' + TK.descKey(kn.owner));
  }
  nodes.sort();
  // per-squad labels (owner / position / hp) instead of a bare count — when a
  // desync happens the snapshot names the exact squad that diverged
  var sq = [];
  var sit = TK.level.getSquadsIterator();
  while (sit.hasNext()) {
    var s = sit.next();
    try {
      var u = s.getMainUnit();
      var p = u ? u.getPosition() : null;
      var px = p ? (p.x != null ? p.x : p.get_x()) : -1;
      var py = p ? (p.y != null ? p.y : p.get_y()) : -1;
      sq.push(TK.descKey(s.getDescription()) + '|' + TK.descKey(s.getOwner()) + '|' +
        Math.round(px / 10) + ',' + Math.round(py / 10) + '|' + Math.round(s.getCurHealth()));
    } catch (e) { sq.push('sq?'); }
  }
  sq.sort();
  // sample the WHOLE roster (page-invariant order, labeled entries) — with 3+
  // players each page's player/enemy split differs and a 2-combatant sample
  // would hash different subsets per page
  var res = [];
  var rsrc = (TK.levelRoster && TK.levelRoster.length) ? TK.levelRoster
    : [TK.level.player(), TK.level.m_def.enemyPlayers[0]];
  rsrc.forEach(function (c) {
    var race = '';
    try { race = c.getRace()._hx_index + '#'; } catch (e) { }
    res.push(race + TK.descKey(c.description) + '|' + Math.round(c.getGold()) + '/' + Math.round(c.getMana()));
  });
  res.sort();
  var parts = nodes.concat(sq, res);
  if (TK.lockstep.inMatch) parts.push('clock:' + TK.lockstep.rate + ':' + TK.lockstep.simStep);
  return parts;
};

TK.stateHash = function () {
  return TK._fnv1a(TK.stateHashParts().join('|'));
};

TK.lockstep = {
  inMatch: false, frame: 0, acc: 0, rate: 1, simStep: 0,
  pendingLocal: [], sentForFrame: -1,
  batches: new Map(),
  myId: 'A', desynced: false, stallSince: null,
  hashes: new Map(), remoteHashes: new Map(),
  onSendTick: null, onSendHash: null,
};

// Network speed is a shared setting. A click requests an absolute rate;
// the HUD changes only when all clients receive the same input batch.
var origSpeed = hud_GamePanel.prototype.OnSpeed;
hud_GamePanel.prototype.OnSpeed = function (button) {
  var L = TK.lockstep;
  if (!L.inMatch) return origSpeed.call(this, button);
  if (TK.active && TK.ready) L.pendingLocal.push({ k:'speed', rate:L.rate === 1 ? 2 : 1 });
};

TK.lockstep.start = function (seed, myId) {
  var L = TK.lockstep;
  L.rate = 1; L.simStep = 0; L.execFrame = null;
  L.inMatch = true; L.frame = 0; L.acc = 0;
  L.pendingLocal = []; L.sentForFrame = -1; L.batches = new Map();
  L.myId = myId; L.desynced = false; L.stallSince = null;
  L.hashes = new Map(); L.remoteHashes = new Map();
  L.seed = seed >>> 0;
  L.rng = TK._mulberry32(L.seed);
  L.drawCounts = new Map();
  if (!TK._origRandom) TK._origRandom = Math.random;
  Math.random = function () {
    // diagnostics ring: draws per frame (+ first-draw stack) — a desync's
    // first diverging frame is the one whose draw counts stop matching
    var f = L.execFrame != null ? L.execFrame : -1;
    var c = L.drawCounts.get(f) || 0;
    L.drawCounts.set(f, c + 1);
    if (c === 0) { try { L.drawCounts.set('s' + f, String(new Error().stack || '').split('\n').slice(2, 5).join('|').slice(0, 300)); } catch (e) { } }
    if (L.drawCounts.size > 240) {
      var oldest = null;
      L.drawCounts.forEach(function (_, k) { if (typeof k === 'number' && (oldest === null || k < oldest)) oldest = k; });
      if (oldest !== null) { L.drawCounts.delete(oldest); L.drawCounts.delete('s' + oldest); }
    }
    return L.rng();
  };
};

TK.lockstep.stop = function () {
  TK.lockstep.inMatch = false;
  if (TK._origRandom) Math.random = TK._origRandom;
};

TK.lockstep.setBatch = function (frame, actionsByClient) {
  TK.lockstep.batches.set(frame, actionsByClient);
};

TK.lockstep.onRemoteHash = function (frame, hash) {
  var L = TK.lockstep;
  L.remoteHashes.set(frame, hash);
  var mine = L.hashes.get(frame);
  if (mine !== undefined && mine !== hash && !L.desynced) {
    L.desynced = true;
    TK.desyncBanner(true);
  }
};

TK.lockstep.onFrame = function (realDt) {       // returns steps executed (0 = stalled)
  var L = TK.lockstep;
  if (!L.inMatch) return null;
  L.acc += Math.min(realDt, 0.25);
  var steps = 0;
  while (L.inMatch && L.acc >= TK_TICK && steps < 3) {
    var next = L.frame + 1;
    if (L.sentForFrame < next) {
      L.sentForFrame = next;
      if (L.onSendTick) L.onSendTick(next, L.pendingLocal);
      L.pendingLocal = [];
    }
    var batch = L.batches.get(next);
    if (!batch) break;                          // waiting for opponent's tick — freeze
    L.acc -= TK_TICK; steps++;
    TK._execFrame(next, batch);
  }
  return steps;
};

TK._execFrame = function (frame, batch) {
  var L = TK.lockstep;
  // replaying a batched command must not re-enter the capture wrappers
  TK.applyingRemote = true;
  try {
    // command stream: command-time draws (squad creation scatter, spell
    // casts) must not depend on how many draws rendering/sounds consumed
    // since the previous frame — that count differs between pages (mouse
    // position, audio state) and used to shift the stream into divergence
    L.rng = TK._mulberry32((L.seed ^ Math.imul(frame, 0x9E3779B9)) >>> 0);
    var rate = L.rate;
    var ids = Object.keys(batch).sort();
    for (var i = 0; i < ids.length; i++) {
      var side = ids[i] === L.myId ? 'local' : 'remote';
      var acts = batch[ids[i]] || [];
      for (var j = 0; j < acts.length; j++) {
        var cmd = acts[j];
        if (cmd && cmd.k === 'speed') {
          if (cmd.rate === 1 || cmd.rate === 2) rate = cmd.rate;
        } else window.TKCmd.apply(TK.level, cmd, side);
      }
    }
  } finally { TK.applyingRemote = false; }
  if (rate !== L.rate) {
    L.rate = rate;
    var button = UiCreator.Find(ui_BattleScr.scr(), 'button_speed_');
    iriysoft_helper_Fwh.ButtonSetVisible(button, '_speed_1', rate === 1);
    iriysoft_helper_Fwh.ButtonSetVisible(button, '_speed_2', rate === 2);
  }
  L.execFrame = frame;
  // Replay inputs once per network frame, then run one or two 50 ms steps.
  // Distinct step seeds keep combat independent of local rendering and audio.
  for (var sub = 0; sub < L.rate; sub++) {
    if (sub && (!TK.active || !L.inMatch)) break;
    L.simStep++;
    L.rng = TK._mulberry32((L.seed ^ Math.imul(L.simStep, 0x85EBCA6B)) >>> 0);
    TK._origProcessScreen.call(TK.battleScr, TK_TICK);
  }
  L.frame = frame;
  if (frame % TK_HASH_EVERY === 0) {
    var h = TK.stateHash();
    L.hashes.set(frame, h);
    if (L.onSendHash) L.onSendHash(frame, h);
    var rh = L.remoteHashes.get(frame);
    if (rh !== undefined && rh !== h && !L.desynced) {
      L.desynced = true;
      TK.desyncBanner(true);
    }
  }
};

// the simulation's rng stream must not depend on draws made earlier in the
// frame by hud/effects/sounds (they differ per page) — reseed at the entry of
// the pure simulation segment (level data update: nodes, squads, income).
// ALSO: the dt=0 input pump must NEVER re-enter the sim — melee push-out and
// similar positional logic are dt-INDEPENDENT, so each dt=0 call moved units;
// pump rates differ per tab (render load) and the micro-drift desynced matches
var origLevelDataUpdate = level_LevelData.prototype.update;
level_LevelData.prototype.update = function (_timeElapsed) {
  var L = TK.lockstep;
  if (TK.active && L.inMatch) {
    if (_timeElapsed === 0) return;
    L.rng = TK._mulberry32((L.seed ^ Math.imul(L.simStep + 1, 0x85EBCA6B)) >>> 0);
  }
  return origLevelDataUpdate.call(this, _timeElapsed);
};

TK._origProcessScreen = BattleScrProto.processScreen;
BattleScrProto.processScreen = function (time_step) {
  if (!TK.active || !TK.lockstep.inMatch) return TK._origProcessScreen.call(this, time_step);
  // Input latches (wasMoved/buttonWasClicked) expire within a 60fps frame —
  // polling them at 20tps dropped every click. Pump the game update with dt=0
  // at rAF rate so hit-tests and UI controllers stay live; dt=0 changes no sim
  // state, and in background tabs rAF freezing is covered by the worker driver.
  if (time_step > 0) TK._origProcessScreen.call(this, 0);
};

// wall-clock driver, immune to background-tab rAF throttling: a dedicated
// worker timer (falls back to a page interval if workers are unavailable)
TK._driveLockstep = function () {
  // only the real relayed match (onSendTick wired) is worker-driven; direct
  // test.step driving supplies its own batches and must stay in charge
  if (!TK.active || !TK.lockstep.inMatch || !TK.battleScr || !TK.lockstep.onSendTick || TK._pauseDriver) {
    TK._lastDriveAt = 0;
    if (!TK._pauseDriver) TK._stallNotice(false);
    return;
  }
  var now = Date.now();
  var dt = TK._lastDriveAt ? Math.min((now - TK._lastDriveAt) / 1000, 0.25) : 0;
  TK._lastDriveAt = now;
  var advanced = TK.lockstep.onFrame(dt);
  var L = TK.lockstep;
  // The next batch is normally absent right after a successful step.
  // Time only a request that has actually been sent and is still unanswered.
  var stalled = !advanced && L.sentForFrame === L.frame + 1 && !L.batches.has(L.frame + 1);
  if (stalled) { if (!L.stallSince) L.stallSince = now; } else { L.stallSince = null; }
  TK._stallNotice(stalled && now - (L.stallSince || now) > 500);
};
try {
  var TK_BLOB = new Blob(['setInterval(function(){postMessage(0)},25)'], { type: 'text/javascript' });
  TK._driverWorker = new Worker(URL.createObjectURL(TK_BLOB));
  TK._driverWorker.onmessage = function () { TK._driveLockstep(); };
} catch (e) {
  setInterval(function () { TK._driveLockstep(); }, 25);
}

// diagnostics heartbeat: frame progress every 5s while in a match
TK._hbCount = 0;
TK._hbLastFrame = -1;
setInterval(function () {
  if (!TK.active || !TK.lockstep.inMatch) { TK._hbCount = 0; TK._hbLastFrame = -1; return; }
  var L = TK.lockstep;
  var advanced = L.frame - TK._hbLastFrame;
  TK._hbLastFrame = L.frame;
  TK._hbCount++;
  if (TK._hbCount % 2 === 0 && TK.hooks && TK.hooks.onHeartbeat) {
    TK.hooks.onHeartbeat({ frame: L.frame, advanced: advanced,
      stalled: advanced < 20,
      desynced: L.desynced, gold: TK.level ? Math.round(TK.level.player().getGold()) : null });
  }
}, 5000);

TK._notice = function (id, text, bg) {
  var el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);color:#fff;padding:6px 14px;border-radius:4px;z-index:99999;display:none;font-family:sans-serif';
    el.textContent = text;
    document.body.appendChild(el);
  }
  return el;
};
TK._stallShown = false;
TK._stallNotice = function (on) {
  if (on === TK._stallShown) return;
  TK._stallShown = on;
  var el = TK._notice('tk-stall', '等待对手…（网络延迟）');
  el.style.background = '#c62828';
  el.style.display = on ? 'block' : 'none';
};
TK.desyncBanner = function (on) {
  var el = TK._notice('tk-desync', '⚠ 状态不同步（desync）已检测，结果可能不一致');
  el.style.background = '#e65100';
  el.style.display = on ? 'block' : 'none';
};

// deterministic E2E driver: run one frame with a fully-specified batch
TK.test.step = function (mineActions, theirActions) {
  var L = TK.lockstep;
  if (!L.inMatch) throw new Error('lockstep not started');
  var batch = {};
  batch[L.myId] = mineActions || [];
  batch[L.myId === 'A' ? 'B' : 'A'] = theirActions || [];
  TK._execFrame(L.frame + 1, batch);
};

// E2E force-finish: drive the same path a real mission-over takes (report via
// hooks, leave lockstep, drop out of net mode) without waiting for the sim
TK.test.finish = function (win) {
  if (!TK.level) return;
  TK._onMissionOverForce(win);
};
TK._onMissionOverForce = function (win) {
  if (TK.hooks.onMissionOver) TK.hooks.onMissionOver(win);
  TK.lockstep.stop();
  TK.active = false;
};

  // E2E: push a wire command into the local queue exactly like a captured
  // player action (relay pipeline: pendingLocal → TICK → TICK_BATCH → apply)
  TK.test.enqueue = function (cmd) {
    TK.lockstep.pendingLocal.push(cmd);
  };

  // The EDA build forbids controlling Westaria (green) units in the first
  // campaign and lets a Westaria player puppet Empire units; worse, Westaria
  // buys EMPIRE-race squads (database override), so race-based gates misfire
  // for the mirrored player. In net battles the selection gate is ownership.
  // (The method lives on LevelLogic's prototype; LevelVisual inherits it.)
  var gateHosts = [level_LevelLogic && level_LevelLogic.prototype,
    level_LevelVisual && level_LevelVisual.prototype];
  for (var gh = 0; gh < gateHosts.length; gh++) {
    var gateProto = gateHosts[gh];
    if (!gateProto || !gateProto.activateSavedIconEvent) continue;
    var origASIE = gateProto.activateSavedIconEvent;
    gateProto.activateSavedIconEvent = function (_squad) {
      if (TK.active && this.m_savedTypeIconEvent === 0 && _squad != null) {
        try {
          if (this.checkPlayerControll(_squad.getOwner())) this.selectSquad(_squad);
        } catch (e) { }
        return;
      }
      return origASIE.call(this, _squad);
    };
    break;
  }

// the campaign company the local save would play (id passed to
// data_LevelInfo.create); the lobby relays the HOST's id so both pages build
// identical combatants regardless of their local saves
TK.test.getCompanyId = function () {
  try {
    var prof = GameApp.gm_ctx_ && GameApp.gm_ctx_.profile;
    var c = prof && prof.selectedCompany();
    return c && c.info() ? c.info().id() : null;
  } catch (e) { return null; }
};

// the save-derived company XP drives unit stats/upgrades; the host's value is
// relayed so both pages align their company before createPlayer
TK.test.getCompanyXp = function () {
  try {
    var prof = GameApp.gm_ctx_ && GameApp.gm_ctx_.profile;
    var c = prof && prof.selectedCompany();
    return c ? Math.round(c.xp()) : null;
  } catch (e) { return null; }
};
TK.test.alignCompanyXp = function (xp) {
  try {
    var prof = GameApp.gm_ctx_ && GameApp.gm_ctx_.profile;
    var c = prof && prof.selectedCompany();
    if (c && c.xp() !== xp) { c.set_xp(xp); return 'aligned:' + Math.round(c.xp()); }
    return 'already:' + (c ? Math.round(c.xp()) : 'no-company');
  } catch (e) { return 'ERR:' + e.message; }
};

// every campaign level (4 companies x 10 missions), id encodes
// companyId*10 + levelNum, plus saved custom maps at id 100+, for the
// lobby's level dropdown
TK.test.getLevelList = function () {
  var out = [];
  for (var cid = 0; cid < 4; cid++) {
    var campName = '战役' + (cid + 1);
    try { campName = TK.__RACE_NAME[data_CompanyInfo.create(cid).getRace()._hx_index] || campName; } catch (e) { }
    for (var i = 0; i < 10; i++) {
      var li = data_LevelInfo.create(cid, i);
      if (li == null) continue;
      var name = null;
      try { name = li.getMissionCaption(); } catch (e) { }
      out.push({ id: cid * 10 + i, name: campName + '·' + ((name && String(name).length) ? String(name) : ('关卡 ' + (i + 1))) });
    }
  }
  try {
    // saved maps (localStorage) plus anything registered in this session —
    // the guest's registry entry arrives via the relayed mapDef before its
    // dropdown must show the host's selection
    var seen = {};
    var addCm = function (d) {
      if (d && d.name && d.id != null && !seen[d.id]) { seen[d.id] = 1; out.push({ id: d.id, name: '自定义·' + d.name, draftOnly: !!d.draftOnly }); }
    };
    var cm = JSON.parse(localStorage.getItem('tk-custom-maps') || '{}');
    Object.keys(cm).sort(function (a, b) { return (+a) - (+b); }).forEach(function (k) { addCm(cm[k]); });
    for (var mid in TK.customMaps) addCm(TK.customMaps[mid]);
  } catch (e) { }
  return out;
};

// the two playable sides of a level for the lobby's faction picker:
// side 0 = the campaign's own player, side 1 = the level's first enemy
// (the PvP mirror pair); labels via engine race names + the game's own
// Chinese race-name table
TK.test.getLevelSides = function (levelId) {
  var out = [{ side: 0, name: '关卡己方' }, { side: 1, name: '关卡敌方' }];
  try {
    if (levelId >= TK.CUSTOM_MAP_BASE) {
      var d = TK.customMaps[levelId];
      if (d == null) {
        var cm = JSON.parse(localStorage.getItem('tk-custom-maps') || '{}');
        d = cm[levelId];
      }
      if (d) {
        var roster = TK.mapRoster(d);
        out[0].name = TK.__RACE_NAME[roster[0]] || out[0].name;
        out[1].name = TK.__RACE_NAME[roster[1]] || out[1].name;
      }
      return out;
    }
    var cid = Math.floor(levelId / 10), ln = levelId % 10;
    // createEnemyPlayers() burns the global combatant-description counter —
    // snapshot and restore so a lobby query can never shift battle numbering
    var counters = base_UniqueDescription.m_allIndexCounters;
    var saved = counters ? counters.h['cmbtnt'] : undefined;
    var li = data_LevelInfo.create(cid, ln);
    var races = [data_CompanyInfo.create(cid).getRace(), li.createEnemyPlayers()[0].getRace()];
    if (counters) { if (saved === undefined) delete counters.h['cmbtnt']; else counters.h['cmbtnt'] = saved; }
    var CN = { 'Rivadis Empire': '瑞瓦迪斯帝国', 'Duchy of Westaria': '西利亚公国', 'Crimson Horde': '卡瑞米森部落', 'Icedales Cult': '艾斯得雷教会' };
    for (var i = 0; i < 2; i++) {
      var en = battle_CombotantData.getCombotantName(races[i]);
      if (en) out[i].name = CN[en] || en;
    }
  } catch (e) { }
  return out;
};
