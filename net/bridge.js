// TakeoverNet bridge — injected by tools/inject-bridge.mjs into takeover.js,
// runs inside the Haxe IIFE after ApplicationMain.main(); all Haxe closure
// vars ($hxClasses, GameApp, ui_BattleScr, ...) are in scope here.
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
  TK.matchConfig = cfg; TK.active = true;
  setTimeout(function () {
    try { GameApp.instance().CreateBattleScr(cfg.levelId); }
    catch (e) { console.error('[TakeoverNet] deep start failed', e); TK.active = false; }
  }, cfg.startInMs || 3000);
};

// ---- patch 1: battle init (race mirror + lockAI + no tutorial) ----
var BattleScrProto = ui_BattleScr.prototype;
var origInitBattleBlock = BattleScrProto.initBattleBlock;

BattleScrProto.initBattleBlock = function () {
  if (!TK.active) { return origInitBattleBlock.call(this); }

  var batDef = new GameBattleDef();
  batDef.resManager = this.m_def.resManager;
  batDef.mouseDeveice = this.m_def.mouseDev;
  batDef.keyboardDevice = this.m_def.keyboardDev;
  var lvlInf = data_LevelInfo.create(this.m_def.profile.selectedCompany().info().id(), this.m_levelNum);
  batDef.levelNum = this.m_levelNum;
  batDef.levelUID = lvlInf.getLevelUID();
  var localPlayer = this.m_def.profile.selectedCompany().createPlayer(lvlInf);
  var enemies = lvlInf.createEnemyPlayers();
  if (TK.matchConfig.team === 1) {          // guest plays the level's enemy side
    batDef.player = enemies[0];
    batDef.enemyPlayers = [localPlayer];
  } else {
    batDef.player = localPlayer;
    batDef.enemyPlayers = [enemies[0]];
  }
  batDef.refHintLayer = new hud_item_HintLayer();
  ui_BattleScr.game_panel_c_.addChild(batDef.refHintLayer.image());
  this.m_gameBattle = new GameBattle(batDef);
  this.m_gameBattle.signalUpdatedLevelStatistic().connect($bind(this, this.onUpdatedLevelStatistic));
  this.m_gameBattle.signalMissionOver().connect(function (stat) { TK._onMissionOver(stat); });
  ui_BattleScr.battle_c_.addChildAt(this.m_gameBattle.image(), 0);
  this.tutorial_wnd_ = null;                // no tutorial in net battles

  TK.battleScr = this;
  TK.level = this.m_gameBattle.m_level;
  TK.level.lockAI = true;                   // suppress scripted enemy AI (same mechanism tutorials use)
  TK._wireCapture();
  if (TK.hooks.onBattleReady) TK.hooks.onBattleReady(TK.level);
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

// ---- patch 2: command capture / injection ----
window.__TK_GAME = { ArmyStat: battle_ArmyStat, SpellData: battle_spell_SpellData };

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

TK._buildNodeMaps = function () {
  TK.keyNodeById = new Map();
  TK.nodeIdByKeyNode = new Map();
  var descToId = new Map();
  TK._parserNodes.forEach(function (node, id) { descToId.set(node.description, id); });
  var it = TK.level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) {
    var kn = it.next();
    var id = descToId.get(kn.nodeDescription);
    if (id != null) { TK.keyNodeById.set(id, kn); TK.nodeIdByKeyNode.set(kn, id); }
  }
};

TK.descKey = function (desc) {
  if (desc == null) return null;
  try { return desc.m_key + '#' + desc.m_index; } catch (e) { return String(desc); }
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

  function wrap(proto, name, encode) {
    var orig = proto[name];
    TK._origLevelFns[name] = orig;
    proto[name] = function () {
      var args = Array.prototype.slice.call(arguments);
      var cmd = (!TK.applyingRemote && TK.active && TK.level) ? encode(args) : null;
      if (cmd && TK.lockstep.inMatch) {
        // lockstep mode: defer local commands to the next frame batch for determinism
        TK.lockstep.pendingLocal.push(cmd);
        return;
      }
      var r = orig.apply(this, args);
      if (cmd && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
      return r;
    };
  }
  var knId = function (knOrNode) {
    return (TK.nodeIdByKeyNode && knOrNode) ? TK.nodeIdByKeyNode.get(knOrNode) : null;
  };

  wrap(level_Level.prototype, 'castSpell', function (a) {
    var sd = a[0], c = a[1];
    return (sd && c === TK.level.player()) ? { k: 'spell', id: sd.id, x: sd.position.x, y: sd.position.y } : null;
  });
  wrap(level_Level.prototype, 'castUltimateSpell', function (a) {
    return a[0] === TK.level.player() ? { k: 'ult' } : null;
  });
  wrap(level_LevelVisual.prototype, 'buyUnit', function (a) {
    var id = knId(a[1]);
    return (id != null && a[0]) ? { k: 'buy', unit: TK._armyName(a[0]), node: id } : null;
  });
  wrap(level_LevelVisual.prototype, 'buildSupplyBuilding', function (a) {
    var id = knId(a[0]);
    return id != null ? { k: 'build', node: id, type: a[1] } : null;
  });
  wrap(level_LevelLogic.prototype, 'sendToAttackFrom', function (a) {
    var id = knId(a[0]);
    var own = false;
    try {
      var od = a[1] && a[1].getOwner();
      var pd = TK.level.player().description;
      own = od === pd || TK.descKey(od) === TK.descKey(pd);
    } catch (e) { }
    return (id != null && own) ? { k: 'atk', node: id } : null;
  });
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
  var sq = 0, sit = TK.level.getSquadsIterator();
  while (sit.hasNext()) { sq++; sit.next(); }
  var res = [];
  [TK.level.player(), TK.level.m_def.enemyPlayers[0]].forEach(function (c) {
    var race = '';
    try { race = c.getRace()._hx_index + '#'; } catch (e) { }
    res.push(race + TK.descKey(c.description) + '|' + Math.round(c.getGold()) + '/' + Math.round(c.getMana()));
  });
  res.sort();
  return nodes.concat(['sq' + sq], res);
};

TK.stateHash = function () {
  return TK._fnv1a(TK.stateHashParts().join('|'));
};

TK.lockstep = {
  inMatch: false, frame: 0, acc: 0,
  pendingLocal: [], sentForFrame: -1,
  batches: new Map(),
  myId: 'A', desynced: false, stallSince: null,
  hashes: new Map(), remoteHashes: new Map(),
  onSendTick: null, onSendHash: null,
};

TK.lockstep.start = function (seed, myId) {
  var L = TK.lockstep;
  L.inMatch = true; L.frame = 0; L.acc = 0;
  L.pendingLocal = []; L.sentForFrame = -1; L.batches = new Map();
  L.myId = myId; L.desynced = false; L.stallSince = null;
  L.hashes = new Map(); L.remoteHashes = new Map();
  L.seed = seed >>> 0;
  L.rng = TK._mulberry32(L.seed);
  if (!TK._origRandom) TK._origRandom = Math.random;
  Math.random = function () { return L.rng(); };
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
  while (L.acc >= TK_TICK && steps < 3) {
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
    var ids = Object.keys(batch).sort();
    for (var i = 0; i < ids.length; i++) {
      var side = ids[i] === L.myId ? 'local' : 'remote';
      var acts = batch[ids[i]] || [];
      for (var j = 0; j < acts.length; j++) window.TKCmd.apply(TK.level, acts[j], side);
    }
  } finally { TK.applyingRemote = false; }
  // reseed the shared PRNG every frame: any Math.random consumed by rendering
  // or timers between frames can no longer shift the simulation's stream
  L.rng = TK._mulberry32((L.seed ^ Math.imul(frame, 0x9E3779B9)) >>> 0);
  TK._origProcessScreen.call(TK.battleScr, TK_TICK);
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

TK._origProcessScreen = BattleScrProto.processScreen;
BattleScrProto.processScreen = function (time_step) {
  if (!TK.active || !TK.lockstep.inMatch) return TK._origProcessScreen.call(this, time_step);
  // lockstep frames are driven by the worker timer below: requestAnimationFrame
  // is frozen in background tabs, which would stall the whole match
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
  TK.lockstep.onFrame(dt);
  var L = TK.lockstep;
  var stalled = !L.batches.has(L.frame + 1);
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
