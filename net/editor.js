// Takeover 自定义开局 + 自定义地图编辑器 —— DOM 覆盖层。
// 「开局设置」：双方资源 / 节点归属 / 初始驻军（scenario JSON，随 LEVEL 中继，
//   bridge TK.applyScenario 在两端确定性应用）。
// 「自定义地图」：画布上摆节点、连线，产出 mapDef JSON（levelId 100+），
//   bridge 的解析器钩子用合成标记容器 + 基础关卡地形构建战斗。
(function () {
  const UNITS = ['步兵', '弓箭手', '骑兵', '攻城', '魔法'];   // CombatUnitData id 0-5
  const LS_SCEN = 'tk-scenarios';
  const LS_MAPS = 'tk-custom-maps';
  const NODE_TYPES = [['castle', '城堡'], ['town', '城镇'], ['camp', '营地'], ['tower', '魔法塔'], ['empty', '空地'], ['chest', '宝箱'], ['build', '矿位'], ['ogre', '食人魔守卫']];
  const NODE_COLORS = [['green', '绿·公国'], ['purple', '紫·帝国'], ['blue', '蓝·教会'], ['red', '红·部落']];
  const RACES = [[1, '瑞瓦迪斯帝国'], [2, '西利亚公国'], [3, '卡瑞米森部落'], [4, '艾斯得雷教会']];
  const TYPE_COLOR = { green: '#3fa34d', purple: '#8a5cf6', blue: '#3f7fd6', red: '#d64545' };

  const state = {
    mode: 'scen',       // 'scen' | 'map'
    draft: null,        // scenario draft
    enabled: false,
    nodes: [],          // preview key nodes [{id, side}]
    sides: null,
    busy: false,
    map: null,          // custom map draft
    mapId: null,        // assigned custom id (100+)
    tool: 'node',       // node | edge | erase
    selNode: -1,        // index into state.map.nodes
    edgeFrom: -1,
  };

  const TK = () => window.TakeoverNet;
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

  function sideName(side) {
    if (!state.sides) return side === 0 ? '关卡己方' : '关卡敌方';
    const s = state.sides.find(x => x.side === side);
    return s ? s.name : '第三方';
  }

  function blankDraft(levelId) {
    return { v: 1, levelId, gold: [null, null], mana: [null, null], nodes: [], squads: [] };
  }

  // ---------- preview (scenario / custom map alike) ----------
  function waitFor(cond, timeout) {
    return new Promise((res, rej) => {
      const t0 = Date.now();
      (function poll() {
        let v = null;
        try { v = cond(); } catch (e) { }
        if (v) return res(v);
        if (Date.now() - t0 > timeout) return rej(new Error('preview timeout'));
        setTimeout(poll, 120);
      })();
    });
  }

  async function preview(levelId, extra) {
    const T = TK();
    if (!T || !T.test) throw new Error('游戏桥接未就绪');
    if (T.lockstep.inMatch) throw new Error('对局中不可编辑');
    T.lockstep.stop();
    const cfg = { levelId, team: 0, seed: 1, startInMs: 30 };
    if (state.mode === 'scen') {
      cfg.scenario = state.enabled && state.draft && state.draft.levelId === levelId ? state.draft : null;
    } else {
      cfg.mapDef = extra && extra.mapDef;
    }
    cfg.preview = true;
    if (levelId >= 100 && !cfg.mapDef) {
      cfg.mapDef = T.test.getCustomMapDef(levelId);
      if (!cfg.mapDef || cfg.mapDef.draftOnly) throw new Error('请先完成并保存地图');
    }
    T.activate(cfg);
    await waitFor(() => T.ready && T.level && T.matchConfig === cfg, 45000);
    if (extra || state.mode !== 'scen' || +ui.level.value !== levelId) return;
    state.nodes = T.test.getEditorNodes();
    try { state.sides = T.test.getLevelSides(levelId); } catch (e) { state.sides = null; }
  }

  // ---------- persistence ----------
  function savedList() {
    try { return JSON.parse(localStorage.getItem(LS_SCEN) || '{}'); } catch (e) { return {}; }
  }
  function saveLocal(name, sc) {
    const all = savedList();
    all[name] = sc;
    localStorage.setItem(LS_SCEN, JSON.stringify(all));
  }
  function mapList() {
    try { return JSON.parse(localStorage.getItem(LS_MAPS) || '{}'); } catch (e) { return {}; }
  }
  function saveMap(id, def) {
    const all = mapList();
    def.id = id;
    all[id] = def;
    localStorage.setItem(LS_MAPS, JSON.stringify(all));
  }

  // ---------- UI ----------
  let ui = {};

  function buildUI() {
    const root = el('div');
    root.id = 'tk-editor';
    root.innerHTML = `
      <div class="tk-ed-box">
        <div class="tk-ed-tabs">
          <button class="tk-tab-scen">开局设置</button>
          <button class="tk-tab-map">自定义地图</button>
        </div>

        <div class="tk-pane-scen">
          <h3>自定义开局</h3>
          <div class="tk-ed-row">
            <label class="tk-sc-en-wrap"><input type="checkbox" class="tk-sc-en"> 启用自定义开局（房主生效）</label>
            <select class="tk-sc-level"></select>
            <button class="tk-sc-reload">重新预览</button>
          </div>
          <div class="tk-sc-sides tk-ed-hint"></div>
          <div class="tk-ed-row">
            金币: <input class="tk-sc-g0" type="number" min="0" max="99999" placeholder="默认"> /
                  <input class="tk-sc-g1" type="number" min="0" max="99999" placeholder="默认">
            &nbsp;法力: <input class="tk-sc-m0" type="number" min="0" max="99" placeholder="默认"> /
                   <input class="tk-sc-m1" type="number" min="0" max="99" placeholder="默认">
          </div>
          <div class="tk-ed-sub">节点归属（可选：改为任一方）</div>
          <div class="tk-sc-nodes tk-ed-scroll"></div>
          <div class="tk-ed-sub">初始驻军</div>
          <div class="tk-sc-squads tk-ed-scroll"></div>
          <button class="tk-sc-addsq">+ 添加驻军</button>
          <div class="tk-ed-row">
            <button class="tk-sc-save">存到本地</button>
            <select class="tk-sc-saved"></select>
            <button class="tk-sc-load">载入</button>
            <button class="tk-sc-clear">清空</button>
          </div>
          <div class="tk-ed-row">
            <button class="tk-sc-export">导出为文本</button>
            <button class="tk-sc-import">从文本导入</button>
          </div>
          <textarea class="tk-sc-io" rows="3" placeholder="导出的自定义开局 JSON（可发给对方）"></textarea>
          <div class="tk-sc-status tk-ed-hint"></div>
        </div>

        <div class="tk-pane-map" style="display:none">
          <div class="tk-mp-main">
            <div class="tk-mp-tools">
              <button class="tk-mp-t-node" title="放置或拖动节点 (1)">放置</button>
              <button class="tk-mp-t-edge" title="选择两个端点 (2)">连路</button>
              <button class="tk-mp-t-erase" title="删除节点或道路 (3)">擦除</button>
              <i></i><button class="tk-mp-undo" title="Ctrl + Z">↶ 撤销</button>
              <button class="tk-mp-redo" title="Ctrl + Y">↷ 重做</button>
              <button class="tk-mp-connect">自动连路</button>
              <label><input type="checkbox" class="tk-mp-grid"> 吸附</label>
            </div>
            <div class="tk-mp-board"><canvas class="tk-mp-canvas" tabindex="0" width="1600" height="1200" aria-label="地图编辑画布"></canvas></div>
            <div class="tk-mp-hint"></div>
          </div>
          <aside class="tk-mp-side">
            <div class="tk-mp-head">地图设置</div>
            <input aria-label="地图名称" class="tk-mp-name" maxlength="24" value="我的地图">
            <label>地形<select class="tk-mp-base"></select></label>
            <label>主阵营<select class="tk-mp-camp"></select></label>
            <label>双人对手<select class="tk-mp-enemy"></select></label>
            <div class="tk-mp-pair"><button class="tk-mp-duel">双人布局</button><button class="tk-mp-melee">四国布局</button></div>
            <div class="tk-mp-head"><span class="tk-mp-selection">放置新节点</span><button class="tk-mp-deselect">取消选中</button></div>
            <label>类型<select class="tk-mp-type"></select></label>
            <div class="tk-mp-types"></div>
            <label>归属<select class="tk-mp-color"></select></label>
            <div class="tk-mp-palette"></div>
            <div class="tk-mp-head">本地地图</div>
            <div class="tk-mp-library"><select aria-label="已存地图" class="tk-mp-saved"></select><button class="tk-mp-load">载入</button></div>
            <div class="tk-mp-pair"><button class="tk-mp-import">导入 JSON</button><button class="tk-mp-export">导出 JSON</button></div>
            <input hidden type="file" class="tk-mp-file" accept=".json,application/json">
          </aside>
          <div class="tk-mp-foot">
            <div><strong class="tk-mp-count"></strong><div class="tk-mp-status" role="status"></div></div>
            <button class="tk-mp-new">新建</button><button class="tk-mp-copy">另存为</button>
            <button class="tk-mp-preview">试玩</button><button class="tk-mp-save">保存并选用</button>
          </div>
        </div>

        <button class="tk-sc-close">关闭</button>
      </div>`;
    document.body.appendChild(root);

    ui = {
      root,
      tabScen: root.querySelector('.tk-tab-scen'),
      tabMap: root.querySelector('.tk-tab-map'),
      paneScen: root.querySelector('.tk-pane-scen'),
      paneMap: root.querySelector('.tk-pane-map'),
      en: root.querySelector('.tk-sc-en'),
      level: root.querySelector('.tk-sc-level'),
      reload: root.querySelector('.tk-sc-reload'),
      sides: root.querySelector('.tk-sc-sides'),
      g0: root.querySelector('.tk-sc-g0'), g1: root.querySelector('.tk-sc-g1'),
      m0: root.querySelector('.tk-sc-m0'), m1: root.querySelector('.tk-sc-m1'),
      nodes: root.querySelector('.tk-sc-nodes'),
      squads: root.querySelector('.tk-sc-squads'),
      addsq: root.querySelector('.tk-sc-addsq'),
      save: root.querySelector('.tk-sc-save'),
      saved: root.querySelector('.tk-sc-saved'),
      load: root.querySelector('.tk-sc-load'),
      clear: root.querySelector('.tk-sc-clear'),
      exp: root.querySelector('.tk-sc-export'),
      imp: root.querySelector('.tk-sc-import'),
      io: root.querySelector('.tk-sc-io'),
      status: root.querySelector('.tk-sc-status'),
      close: root.querySelector('.tk-sc-close'),
      mpName: root.querySelector('.tk-mp-name'),
      mpBase: root.querySelector('.tk-mp-base'),
      mpCamp: root.querySelector('.tk-mp-camp'),
      mpEnemy: root.querySelector('.tk-mp-enemy'),
      mpType: root.querySelector('.tk-mp-type'),
      mpColor: root.querySelector('.tk-mp-color'),
      canvas: root.querySelector('.tk-mp-canvas'),
      mpStatus: root.querySelector('.tk-mp-status'),
      mpSaved: root.querySelector('.tk-mp-saved'),
    };

    // ---- tabs ----
    ui.tabScen.onclick = () => setMode('scen');
    ui.tabMap.onclick = () => setMode('map');

    // ---- scenario pane (as before) ----
    ui.en.onchange = () => {
      state.enabled = ui.en.checked;
      if (state.enabled) {
        ensureDraft();
        state.draft.levelId = +ui.level.value || 0;
        status('已启用：对局将使用下面的自定义设置');
      } else status('已停用');
      refreshSides();
      sendToRoom();
    };
    ui.level.onchange = () => switchLevel(+ui.level.value);
    ui.reload.onclick = () => switchLevel(+ui.level.value).catch(e => status(e.message));
    for (const k of ['g0', 'g1', 'm0', 'm1']) {
      ui[k].onchange = () => {
        ensureDraft();
        state.draft.gold[0] = ui.g0.value === '' ? null : Math.max(0, +ui.g0.value | 0);
        state.draft.gold[1] = ui.g1.value === '' ? null : Math.max(0, +ui.g1.value | 0);
        state.draft.mana[0] = ui.m0.value === '' ? null : Math.max(0, +ui.m0.value | 0);
        state.draft.mana[1] = ui.m1.value === '' ? null : Math.max(0, +ui.m1.value | 0);
        sendToRoom();
      };
    }
    ui.addsq.onclick = () => {
      ensureDraft();
      const first = state.nodes.length ? state.nodes[0].id : null;
      state.draft.squads.push({ node: first, owner: 0, unit: 0, n: 1 });
      renderSquads(); sendToRoom();
    };
    ui.save.onclick = () => {
      if (!state.draft) return status('还没有可保存的自定义开局');
      const name = '自定义 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
      saveLocal(name, state.draft);
      refreshSaved(); status('已保存到本地：' + name);
    };
    ui.load.onclick = () => {
      const all = savedList(); const sc = all[ui.saved.value];
      if (!sc) return status('先选择一个已保存的自定义开局');
      applyDraft(sc); status('已载入');
    };
    ui.clear.onclick = () => { state.enabled = false; ui.en.checked = false; applyDraft(blankDraft(+ui.level.value || 0), false); status('已清空'); };
    ui.exp.onclick = () => { ui.io.value = state.draft ? JSON.stringify(state.draft) : ''; status('已导出，可复制发给对方'); };
    ui.imp.onclick = () => {
      try {
        const sc = JSON.parse(ui.io.value);
        if (!sc || typeof sc !== 'object' || !Number.isInteger(sc.levelId)) throw new Error('不是有效的自定义开局 JSON');
        applyDraft(sc); status('导入成功');
      } catch (e) { status('导入失败: ' + e.message); }
    };
    ui.close.onclick = () => ui.root.classList.remove('tk-ed-open');

    // ---- map pane ----
    fillLevelSelect();
    fillMapSelects();
    refreshSaved();
    wireMapPane();
  }

  function setMode(m) {
    state.mode = m;
    ui.tabScen.classList.toggle('tk-tab-on', m === 'scen');
    ui.tabMap.classList.toggle('tk-tab-on', m === 'map');
    ui.paneScen.style.display = m === 'scen' ? '' : 'none';
    ui.paneMap.style.display = m === 'map' ? '' : 'none';
    if (m === 'map' && !state.map) newMap();
    ui.root.classList.toggle('tk-edit-map',m === 'map');
    if (m === 'map') refreshMap();
    else if (ui.root.classList.contains('tk-ed-open') && !state.nodes.length) switchLevel(+ui.level.value);
  }

  // ================= scenario pane =================
  function fillLevelSelect() {
    let levels = null;
    try { levels = TK().test.getLevelList(); } catch (e) { }
    const option = l => new Option((l.id+1)+'. '+l.name,l.id);
    ui.level.replaceChildren(...(levels || []).filter(l => !l.draftOnly).map(option));
    ui.mpBase.replaceChildren(...(levels || []).filter(l => l.id < 30).map(l => new Option((l.id+1)+'. '+l.name,l.id+1)));
    ui.mpBase.value = '19';
  }

  function refreshSaved() {
    ui.saved.innerHTML = Object.keys(savedList()).map(n => `<option>${n}</option>`).join('');
  }

  function status(t) { ui.status.textContent = t; }
  function mpStatus(t) { ui.mpStatus.textContent = t; }

  function ensureDraft() {
    if (!state.draft) state.draft = blankDraft(+ui.level.value || 0);
  }

  function applyDraft(sc, enabled = true) {
    state.draft = JSON.parse(JSON.stringify(sc));
    state.enabled = ui.en.checked = enabled;
    const lv = document.querySelector('#tk-lobby .tk-level');
    if (lv) { lv.value = String(state.draft.levelId); lv.dispatchEvent(new Event('change')); }
    ui.level.value = String(state.draft.levelId);
    ui.g0.value = state.draft.gold[0] == null ? '' : state.draft.gold[0];
    ui.g1.value = state.draft.gold[1] == null ? '' : state.draft.gold[1];
    ui.m0.value = state.draft.mana[0] == null ? '' : state.draft.mana[0];
    ui.m1.value = state.draft.mana[1] == null ? '' : state.draft.mana[1];
    switchLevel(state.draft.levelId).catch(e => status(e.message));
  }

  async function switchLevel(levelId) {
    if (state.busy || state.mode !== 'scen') return;
    state.busy = true;
    status('预览加载中…');
    try {
      ensureDraft();
      if (state.draft.levelId !== levelId) {
        state.draft.nodes = [];
        state.draft.squads = [];
        state.draft.levelId = levelId;
      }
      await preview(levelId);
      if (state.mode !== 'scen' || +ui.level.value !== levelId || !ui.root.classList.contains('tk-ed-open')) return;
      renderSideHeaders(); renderNodes(); renderSquads();
      sendToRoom();
      status('预览就绪（' + state.nodes.length + ' 个节点）');
    } catch (e) {
      status('预览失败: ' + e.message);
    }
    finally {
      state.busy = false;
      if (state.mode === 'map') refreshMap();
      else if (+ui.level.value !== levelId && ui.root.classList.contains('tk-ed-open')) switchLevel(+ui.level.value);
    }
  }

  function renderSideHeaders() {
    const s = state.sides || [{ side: 0, name: '关卡己方' }, { side: 1, name: '关卡敌方' }];
    ui.sides.textContent = '阵营: ' + s.map(x => x.name).join(' / ');
  }

  function renderNodes() {
    ui.nodes.innerHTML = '';
    if (!state.nodes.length) { ui.nodes.appendChild(el('div', 'tk-ed-hint', '（无节点）')); return; }
    for (const n of state.nodes) {
      const row = el('div', 'tk-sc-nrow');
      const cur = n.side === -1 ? '第三方' : sideName(n.side);
      const ov = state.draft && state.draft.nodes.find(o => o.id === n.id);
      row.innerHTML = `<span class="tk-sc-nid">${n.id}</span><span class="tk-sc-nown">${cur}</span>`;
      const sel = el('select', 'tk-sc-nsel');
      sel.innerHTML = `<option value="">保持</option><option value="0">${sideName(0)}</option><option value="1">${sideName(1)}</option>`;
      if (ov != null) sel.value = String(ov.owner);
      sel.onchange = () => {
        ensureDraft();
        state.draft.nodes = state.draft.nodes.filter(o => o.id !== n.id);
        if (sel.value !== '') state.draft.nodes.push({ id: n.id, owner: +sel.value });
        sendToRoom(); switchLevel(+ui.level.value).catch(() => { });
      };
      row.appendChild(sel);
      ui.nodes.appendChild(row);
    }
  }

  function renderSquads() {
    ui.squads.innerHTML = '';
    const list = (state.draft && state.draft.squads) || [];
    list.forEach((sq, i) => {
      const row = el('div', 'tk-sc-qrow');
      const nsel = el('select');
      nsel.innerHTML = state.nodes.map(n => `<option value="${n.id}">${n.id}</option>`).join('');
      if (sq.node != null) nsel.value = String(sq.node);
      nsel.onchange = () => { sq.node = nsel.value; sendToRoom(); };
      const osel = el('select');
      osel.innerHTML = `<option value="0">${sideName(0)}</option><option value="1">${sideName(1)}</option>`;
      osel.value = String(sq.owner);
      osel.onchange = () => { sq.owner = +osel.value; sendToRoom(); };
      const usel = el('select');
      usel.innerHTML = UNITS.map((u, k) => `<option value="${k}">${u}</option>`).join('');
      usel.value = String(sq.unit | 0);
      usel.onchange = () => { sq.unit = +usel.value; sendToRoom(); };
      const nin = el('input'); nin.type = 'number'; nin.min = '1'; nin.max = '5'; nin.value = String(sq.n || 1); nin.style.width = '44px';
      nin.onchange = () => { sq.n = Math.max(1, Math.min(5, +nin.value | 0)); sendToRoom(); };
      const del = el('button', 'tk-ghost', '删');
      del.onclick = () => { state.draft.squads.splice(i, 1); renderSquads(); sendToRoom(); };
      row.append(nsel, osel, usel, nin, del);
      ui.squads.appendChild(row);
    });
    if (!list.length) ui.squads.appendChild(el('div', 'tk-ed-hint', '（无，用「+ 添加驻军」放置初始部队）'));
  }

  function refreshSides() { if (state.sides) renderSideHeaders(); }

  // notify the lobby so the host's selection (level + scenario + map) is relayed
  function sendToRoom() {
    if (window.__tkLobbySendLevel) window.__tkLobbySendLevel();
  }

  // ================= custom map pane =================
  const mp = key => ui.paneMap.querySelector('.tk-mp-' + key);
  const camps = ['green', 'red', 'blue', 'purple'];
  const races = [null, 'purple', 'green', 'red', 'blue'];
  const isBase = n => /^(castle|town|camp|tower)$/.test(n.type);
  const dist = (a,b) => Math.hypot(a.x-b.x, a.y-b.y);
  const snapshot = () => JSON.stringify(state.map);
  const selected = () => state.map.nodes[state.selNode];
  const undo = [], redo = [];
  let baseline, drag, cursor, trial, atlas, blueprint, terrainKey;
  const terrain = document.createElement('canvas');
  terrain.width = 1600;
  terrain.height = 1200;

  function fillMapSelects() {
    for (const [select, choices] of [
      [ui.mpCamp, [2,3,4,1].map((v,i) => [i,RACES[v-1][1]])],
      [ui.mpEnemy,RACES], [ui.mpType,NODE_TYPES], [ui.mpColor,NODE_COLORS]
    ]) select.replaceChildren(...choices.map(([id,name]) => new Option(name,id)));
    for (const [type,label] of NODE_TYPES) {
      const btn = el('button');
      btn.dataset.type = type;
      btn.textContent = type === 'ogre' ? '食人魔' : label;
      btn.onclick = () => { ui.mpType.value = type; ui.mpType.onchange(); };
      mp('types').append(btn);
    }
    for (const [color,label] of NODE_COLORS) {
      const btn = el('button');
      btn.dataset.color = color;
      btn.style.setProperty('--swatch', TYPE_COLOR[color]);
      btn.textContent = label.slice(2);
      btn.onclick = () => { ui.mpColor.value = color; ui.mpColor.onchange(); };
      mp('palette').append(btn);
    }
    refreshMapSaved();
  }

  function refreshMapSaved() {
    ui.mpSaved.replaceChildren(...Object.values(mapList()).map(d =>
      new Option((d.draftOnly ? '草稿 · ' : '') + d.name, d.id)));
    mp('load').disabled = !ui.mpSaved.length;
    if (!ui.mpSaved.length) ui.mpSaved.add(new Option('暂无地图',''));
  }

  function openMap(map, id = null, imported = false) {
    state.map = map;
    state.mapId = id;
    undo.length = redo.length = 0;
    baseline = imported ? '' : snapshot();
    ui.mpColor.value = camps[map.camp];
    ui.mpType.value = 'castle';
    state.tool = 'node';
    restoreFields();
  }

  function newMap() {
    openMap({name:'我的地图',baseLevel:19,camp:0,enemyRace:3,nodes:[],edges:[]});
  }

  function restoreFields() {
    const d = state.map;
    ui.mpName.value = d.name;
    ui.mpBase.value = d.baseLevel;
    ui.mpCamp.value = d.camp;
    ui.mpEnemy.value = d.enemyRace;
    selectNode(-1);
  }

  function record(before) {
    if (snapshot() !== before) {
      undo.push(before);
      if (undo.length > 80) undo.shift();
      redo.length = 0;
    }
    refreshMap();
  }

  function historyStep(from,to) {
    if (drag || !from.length) return;
    to.push(snapshot());
    state.map = JSON.parse(from.pop());
    restoreFields();
  }

  function selectNode(i) {
    state.selNode = i;
    state.edgeFrom = -1;
    if (selected()) {
      ui.mpType.value = selected().type;
      ui.mpColor.value = selected().color;
    }
    refreshMap();
  }

  function setTool(tool) {
    state.tool = tool;
    selectNode(-1);
  }

  // Component sets allow the same check for validation and shortest new roads.
  function components(d, connect = false) {
    const parent = new Map(d.nodes.map(n => [n.id,n.id]));
    const root = a => {
      while (parent.get(a) !== a) a = parent.get(a);
      return a;
    };
    let count = d.nodes.length;
    function join(a,b) {
      const x = root(a), y = root(b);
      if (x === y) return false;
      parent.set(x,y);
      count--;
      return true;
    }
    for (const e of d.edges) join(...e);
    if (connect && count > 1) {
      const pairs = [];
      d.nodes.forEach((a,i) => {
        for (const b of d.nodes.slice(i+1)) pairs.push([a.id,b.id,dist(a,b)]);
      });
      for (const [a,b] of pairs.sort((a,b) => a[2]-b[2])) {
        if (join(a,b)) d.edges.push([a,b]);
        if (count === 1) break;
      }
    }
    return count;
  }

  function issue(d) {
    const colors = new Set(d.nodes.filter(n => n.type === 'castle').map(n => n.color));
    if (!colors.has(camps[d.camp])) return '先放一座主阵营城堡，或选择现成布局';
    if (colors.size < 2) return '还需放置一座其他阵营的城堡';
    if (d.nodes.some(n => isBase(n) && !colors.has(n.color))) return '请为每个参战阵营放置城堡';
    if (d.nodes.filter(isBase).length > 100) return '据点数量超过 100';
    const groups = components(d);
    if (groups > 1) return '地图分成 ' + groups + ' 组，可用「自动连路」补齐';
    if (snapshot().length > 120000) return '道路过多，请精简后再联机';
    return '';
  }

  function refreshMap() {
    const d = state.map, n = selected(), error = issue(d);
    for (const tool of ['node','edge','erase']) {
      mp('t-'+tool).setAttribute('aria-pressed',state.tool === tool);
    }
    mp('undo').disabled = !undo.length;
    mp('redo').disabled = !redo.length;
    mp('connect').disabled = components(d) < 2;
    mp('preview').disabled = !!error || state.busy;
    mp('save').textContent = error ? '保存草稿' : '保存并选用';
    mp('selection').textContent = n ? '编辑节点 #' + n.id : '放置新节点';
    mp('deselect').hidden = !n;
    for (const b of mp('types').children) b.setAttribute('aria-pressed',b.dataset.type === ui.mpType.value);
    const neutral = !isBase({type:ui.mpType.value});
    ui.mpColor.disabled = neutral;
    for (const b of mp('palette').children) {
      b.disabled = neutral;
      b.setAttribute('aria-pressed', !neutral && b.dataset.color === ui.mpColor.value);
    }
    const factions = new Set(d.nodes.filter(isBase).map(n => n.color));
    mp('count').textContent = d.nodes.length + ' 节点 · ' + d.edges.length + ' 道路 · ' + factions.size +
      ' 阵营' + (snapshot() !== baseline ? '  /  未保存' : '');
    mp('hint').textContent = state.tool === 'node' ?
      (n ? '拖动调整位置 · 右侧修改属性 · Delete 删除 · Esc 取消选中' : '点击放置 · 拖动移位 · 点击已有节点修改属性  /  1、2、3 切换工具') :
      state.tool === 'edge' ? (state.edgeFrom < 0 ? '依次点击两个节点连路 · 重复连接可拆路' : '选择终点 · Esc 取消连路') :
      '点击道路拆路 · 擦除节点会同时删除相连道路';
    drawMap();
    const outside = blueprint && d.nodes.find(n => !onLand(n));
    mpStatus(error || (outside ? '节点 #' + outside.id + ' 可能在陆地外，请试玩确认' : '道路已连通，可试玩或保存到联机大厅'));
  }

  function nextId() {
    const ids = new Set(state.map.nodes.map(n => n.id));
    const next = Math.max(0,...ids)+10;
    if (next <= 999) return next;
    let id = 1;
    while (ids.has(id)) id++;
    return id;
  }

  function onLand(p) {
    return blueprint.tiles.some(([x,y,sx,sy]) =>
      ((x-p.x)/(128*sx))**2 + ((y-p.y)/(100*sy))**2 <= 1);
  }

  function layout(size) {
    const before = snapshot(), d = state.map;
    const colors = [camps[d.camp],races[d.enemyRace],...camps];
    if (!blueprint) return mpStatus('地形尚未就绪');
    const anchors = blueprint.bases.slice();
    // Some levels have only three bases. Pick missing positions inside the island.
    while (anchors.length < size) {
      let pick, best = 0;
      for (const [tx,ty] of blueprint.tiles) {
        const p = {x:Math.round(tx),y:Math.round(ty)};
        if (p.x < 70 || p.x > 730 || p.y < 100 || p.y > 510) continue;
        const clearance = Math.min(...anchors.map(n => dist(p,n)));
        if (clearance <= best || ![[45,0],[-45,0],[0,35],[0,-35]].every(([x,y]) =>
            onLand({x:p.x+x,y:p.y+y}))) continue;
        best = clearance;
        pick = p;
      }
      if (!pick) return mpStatus('地形空间不足，请手动放置据点');
      anchors.push(pick);
    }
    d.nodes = [];
    d.edges = [];
    for (const color of [...new Set(colors)].slice(0,size)) {
      const distance = p => Math.min(...d.nodes.map(n => dist(n,p)));
      if (d.nodes.length) anchors.sort((a,b) => distance(b)-distance(a));
      const {x,y} = anchors.shift();
      d.nodes.push({id:nextId(),type:'castle',color,x,y,loc:1});
    }
    if (size === 4) {
      const ring = d.nodes.slice().sort((a,b) => Math.atan2(a.y-300,a.x-400)-Math.atan2(b.y-300,b.x-400));
      ring.forEach((n,i) => d.edges.push([n.id,ring[(i+1)%4].id]));
    } else {
      d.edges.push([10,20]);
    }
    setTool('node');
    record(before);
  }

  function removeNode(i) {
    const [n] = state.map.nodes.splice(i,1);
    state.map.edges = state.map.edges.filter(e => !e.includes(n.id));
    state.selNode = state.edgeFrom = -1;
  }

  function hitRoad(p) {
    const d = state.map, nodes = new Map(d.nodes.map(n => [n.id,n]));
    let index = -1, best = 10;
    d.edges.forEach(([a,b],i) => {
      const u = nodes.get(a), v = nodes.get(b), x = v.x-u.x, y = v.y-u.y;
      const t = Math.max(0,Math.min(1,((p.x-u.x)*x+(p.y-u.y)*y)/(x*x+y*y || 1)));
      const delta = dist(p,{x:u.x+t*x,y:u.y+t*y});
      if (delta < best) { index=i; best=delta; }
    });
    return index;
  }

  function point(e, snap = false) {
    const r = ui.canvas.getBoundingClientRect();
    const step = snap && mp('grid').checked ? 20 : 1;
    const clamp = (v,max) => Math.max(16,Math.min(max-16,Math.round(v/step)*step));
    return {x:clamp((e.clientX-r.left)*800/r.width,800),y:clamp((e.clientY-r.top)*600/r.height,600)};
  }

  function bindCanvas() {
    const c = ui.canvas;
    c.onpointerdown = e => {
      if (e.button || drag || !e.isPrimary) return;
      c.focus({preventScroll:true});
      const p = point(e), d = state.map, before = snapshot();
      const i = d.nodes.findIndex(n => dist(p,n) <= 18);
      if (state.tool === 'erase') {
        if (i >= 0) removeNode(i);
        else {
          const edge = hitRoad(p);
          if (edge >= 0) d.edges.splice(edge,1);
        }
      } else if (state.tool === 'edge') {
        if (i < 0 || i === state.edgeFrom) state.edgeFrom = -1;
        else if (state.edgeFrom < 0) state.edgeFrom = i;
        else {
          const a = d.nodes[state.edgeFrom].id, b = d.nodes[i].id;
          const j = d.edges.findIndex(edge => edge.includes(a) && edge.includes(b));
          if (j < 0) d.edges.push([a,b]);
          else d.edges.splice(j,1);
          state.edgeFrom = -1;
        }
      } else if (i >= 0) {
        selectNode(i);
        drag = {pointer:e.pointerId,before,p};
        c.setPointerCapture(e.pointerId);
      } else {
        if (d.nodes.length >= 200) return mpStatus('最多 200 个节点');
        const at = point(e,true);
        if (d.nodes.some(n => dist(n,at)<20)) return mpStatus('节点太近，请换个位置');
        d.nodes.push({id:nextId(),type:ui.mpType.value,color:ui.mpColor.value,...at,loc:1});
        state.selNode = -1;
      }
      record(before);
    };
    c.onpointermove = e => {
      cursor = point(e);
      if (drag && drag.pointer === e.pointerId && dist(drag.p,cursor) > 2) {
        Object.assign(selected(),point(e,true));
        drawMap();
      } else if (state.edgeFrom >= 0) drawMap();
    };
    c.onpointercancel = c.onlostpointercapture = c.onpointerup = e => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const {before} = drag;
      drag = null;
      if (e.type !== 'pointerup' || state.map.nodes.some(n => n !== selected() && dist(n,selected()) < 20))
        state.map = JSON.parse(before);
      record(before);
    };
    c.oncontextmenu = e => { e.preventDefault(); selectNode(-1); };
  }

  const icons = Object.fromEntries(Object.entries({
    castle:'M-10 -9h5v5h3v-5h4v5h3v-5h5v8l-2 2v8h-5v-5a3 3 0 0 0 -6 0v5h-5v-8l-2 -2Z',
    town:'M-11 0L0 -10L11 0H8V9H2V2H-2V9H-8V0Z',
    camp:'M0 -10L11 9H4L0 0L-4 9H-11Z',
    tower:'M0 -12L9 -2H5L7 10H-7L-5 -2H-9Z',
    build:'M-9 -3H-3V-9H3V-3H9V3H3V9H-3V3H-9Z',
    chest:'M-10 -1V-5Q-10 -9 -5 -9H5Q10 -9 10 -5V-1H2V-3H-2V-1ZM-10 1H-2V4H2V1H10V8H-10Z',
    empty:'M0 -10L10 0L0 10L-10 0ZM0 -5L-5 0L0 5L5 0Z',
    ogre:'M-11 -10L-4 -6H4L11 -10L8 3L4 9H-4L-8 3ZM-6 -2L-2 2V-1ZM6 -2L2 -1V2Z'
  }).map(([k,path]) => [k,new Path2D(path)]));

  function paintTerrain(d) {
    if (!blueprint || blueprint.level !== d.baseLevel) {
      blueprint = TK().test.mapBlueprint(d.baseLevel);
      if (blueprint) blueprint.level = d.baseLevel;
    }
    const bases = d.nodes.filter(isBase);
    const key = JSON.stringify([d.baseLevel,!d.nodes.length,bases,mp('grid').checked,atlas.naturalWidth]);
    if (terrainKey === key && blueprint) return;
    terrainKey = key;
    const ctx = terrain.getContext('2d');
    ctx.setTransform(2,0,0,2,0,0);
    ctx.fillStyle = '#192932';
    ctx.fillRect(0,0,800,600);
    if (blueprint && atlas.naturalWidth) {
      const frames = {red:[2,524,263,207],green:[274,774,263,208],blue:[2,735,268,247],purple:[2,313,263,207]};
      ctx.globalAlpha = bases.length ? 0.9 : 0.64;
      function closest(x,y,loc) {
        let owner, best = Infinity;
        for (const n of bases) {
          const r = (x-n.x)**2+(y-n.y)**2 + (loc != null && loc !== n.loc ? 2e9 : 0);
          if (r < best) { best = r; owner = n; }
        }
        return owner;
      }
      // The game keeps whole regions whenever each base has a source layer.
      const sources = new Map(blueprint.bases.map(b => [b.loc,closest(b.x,b.y,b.loc)]));
      const assigned = new Set(sources.values());
      const split = bases.some(n => !assigned.has(n));
      for (const [x,y,sx,sy,loc] of blueprint.tiles) {
        const owner = split ? closest(x,y) : sources.get(loc);
        const rect = frames[owner ? owner.color : 'green'];
        const w = rect[2]*sx, h = rect[3]*sy;
        ctx.drawImage(atlas,...rect,x-w/2,y-h/2,w,h);
      }
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = 'rgba(9,13,20,.21)';
    ctx.fillRect(0,0,800,600);
    const snap = mp('grid').checked;
    ctx.fillStyle = snap ? '#ffffff88' : '#ffffff38';
    for (let x=20;x<800;x+=snap?20:40)
      for (let y=20;y<600;y+=snap?20:40) ctx.fillRect(x-1,y-1,2,2);
    if (!d.nodes.length) {
      ctx.fillStyle = '#13171edb';
      ctx.beginPath();
      ctx.roundRect(198,253,404,94,16);
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffe3a2';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText('点击地图放置第一座城堡',400,294);
      ctx.fillStyle = '#eee';
      ctx.font = '16px sans-serif';
      ctx.fillText('也可以从右侧的双人或四国布局开始',400,323);
    }
  }

  function drawMap() {
    const d = state.map;
    if (!d) return;
    const ctx = ui.canvas.getContext('2d');
    ctx.setTransform(2,0,0,2,0,0);
    paintTerrain(d);
    ctx.drawImage(terrain,0,0,800,600);
    const nodes = new Map(d.nodes.map(n => [n.id,n]));
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [from,to] of d.edges) {
      const a = nodes.get(from), b = nodes.get(to);
      ctx.moveTo(a.x,a.y);
      ctx.lineTo(b.x,b.y);
    }
    ctx.lineWidth = 9; ctx.strokeStyle = '#3e2b21'; ctx.stroke();
    ctx.lineWidth = 5; ctx.strokeStyle = '#f4cc87'; ctx.stroke();
    if (state.edgeFrom >= 0 && cursor) {
      const n = d.nodes[state.edgeFrom];
      ctx.beginPath();
      ctx.moveTo(n.x,n.y);
      ctx.lineTo(cursor.x,cursor.y);
      ctx.strokeStyle = '#fff';
      ctx.setLineDash([6,8]); ctx.stroke(); ctx.setLineDash([]);
    }
    d.nodes.forEach((n,i) => {
      ctx.save();
      ctx.translate(n.x,n.y);
      const r = n.type === 'castle' ? 19 : 15;
      ctx.beginPath(); ctx.arc(0,0,r,0,2*Math.PI);
      ctx.lineWidth = 6; ctx.strokeStyle = '#171723'; ctx.stroke();
      ctx.fillStyle = isBase(n) ? TYPE_COLOR[n.color] : '#645742'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = n.type === 'castle' ? '#ffdf78' : '#eee2ce'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fill(icons[n.type]);
      if (i === state.selNode || i === state.edgeFrom) {
        ctx.beginPath(); ctx.arc(0,0,r+6,0,2*Math.PI);
        ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      const y = n.y > 552 ? -r-19 : r+6;
      const label = n.id + ' ' + NODE_TYPES.find(t => t[0] === n.type)[1];
      ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
      const w = ctx.measureText(label).width+14;
      const x = Math.max(w/2-n.x,Math.min(800-n.x-w/2,0));
      ctx.beginPath(); ctx.roundRect(x-w/2,y,w,21,6);
      ctx.fillStyle = '#15131de8'; ctx.fill();
      ctx.fillStyle = '#fff5d6'; ctx.fillText(label,x,y+15);
      ctx.restore();
    });
  }

  function parseMap(raw) {
    if (!raw || !Array.isArray(raw.nodes) || raw.nodes.length > 200 ||
        !Array.isArray(raw.edges) || !Number.isInteger(raw.baseLevel) || raw.baseLevel < 1 || raw.baseLevel > 30 ||
        !Number.isInteger(raw.camp) || !camps[raw.camp]) throw new Error('地图格式或地形编号有误');
    const ids = new Set();
    const nodes = raw.nodes.map(n => {
      const id = +n.id;
      if (!Number.isInteger(id) || id < 1 || id > 999 || ids.has(id)) throw new Error('节点编号重复或无效');
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y) || n.x<0 || n.x>800 || n.y<0 || n.y>600 ||
          !NODE_TYPES.some(t => t[0] === n.type) || !camps.includes(n.color)) throw new Error('节点属性无效 #' + id);
      ids.add(id);
      return {id,type:n.type,color:n.color,x:n.x,y:n.y,loc:Number.isInteger(n.loc) ? n.loc : 1};
    });
    const edges = [], seen = new Set();
    for (const e of raw.edges) {
      if (!Array.isArray(e) || e.length !== 2) throw new Error('道路格式有误');
      const a = +e[0], b = +e[1];
      if (!ids.has(a) || !ids.has(b) || a === b) throw new Error('道路端点无效');
      const key = Math.min(a,b)+'-'+Math.max(a,b);
      if (!seen.has(key)) { edges.push([a,b]); seen.add(key); }
    }
    return {name:String(raw.name || '我的地图').slice(0,24),baseLevel:raw.baseLevel,camp:raw.camp,
      enemyRace:[1,2,3,4].includes(raw.enemyRace) ? raw.enemyRace : 3,nodes,edges};
  }

  function freeId() {
    const all = mapList();
    let id = 100;
    while (all[id] || TK().customMaps[id]) id++;
    return id;
  }

  function saveMapDraft(copy) {
    const d = state.map;
    const id = copy || state.mapId == null ? freeId() : state.mapId;
    const error = issue(d);
    if (error && mapList()[id] && !mapList()[id].draftOnly)
      return mpStatus('原图可联机，请用「另存为」保存未完成的草稿');
    d.name = ui.mpName.value = d.name.trim() || '我的地图';
    const def = {...d,id,draftOnly:!!error};
    try {
      saveMap(id,def);
      TK().test.registerCustomMap(def,id);
      state.mapId = id;
      baseline = snapshot();
      refreshMapSaved();
      ui.mpSaved.value = id;
      refreshMap();
      if (error) return mpStatus('草稿已保存 · ' + error);
      const lv = document.querySelector('#tk-lobby .tk-level');
      const guest = document.querySelector('#tk-lobby .tk-in-room:not(.tk-is-host)');
      if (guest) return mpStatus('已保存到本地，房间选图由房主操作');
      const levels = TK().test.getLevelList().filter(l => !l.draftOnly);
      for (const sel of [ui.level,lv]) if (sel) {
        sel.replaceChildren(...levels.map(l => new Option((l.id+1)+'. '+l.name,l.id)));
        sel.value = id;
      }
      state.enabled = ui.en.checked = false;
      state.draft = blankDraft(id);
      state.nodes = [];
      ui.nodes.replaceChildren();
      ui.squads.replaceChildren();
      for (const k of ['g0','g1','m0','m1']) ui[k].value = '';
      if (lv) lv.dispatchEvent(new Event('change'));
      mpStatus('已保存「' + d.name + '」，联机大厅已选用');
    } catch (e) { mpStatus('未完成保存：' + e.message); }
  }

  async function previewMap() {
    if (state.busy || issue(state.map) || TK().lockstep.inMatch) return;
    const id = freeId();
    state.busy = true;
    refreshMap();
    mpStatus('正在载入试玩…');
    try {
      const mapDef = JSON.parse(snapshot());
      await preview(id,{mapDef});
      if (state.mode !== 'map' || !ui.root.classList.contains('tk-ed-open') || TK().lockstep.inMatch) return;
      trial = el('button','tk-mp-return','← 返回编辑  (Esc)');
      trial.onclick = returnToMap;
      document.body.append(trial);
      document.body.classList.add('tk-editor-playing');
      ui.root.classList.remove('tk-ed-open');
    } catch (e) { mpStatus('试玩失败：'+e.message); }
    finally {
      if (TK().matchConfig?.preview || TK().matchConfig?.levelId !== id) delete TK().customMaps[id];
      state.busy = false;
      mp('preview').disabled = !!issue(state.map);
    }
  }

  function returnToMap() {
    if (!trial) return;
    trial.remove();
    trial = null;
    document.body.classList.remove('tk-editor-playing');
    if (!TK().lockstep.inMatch) {
      ui.root.classList.add('tk-ed-open');
      refreshMap();
    }
  }

  function wireMapPane() {
    atlas = new Image();
    atlas.onload = drawMap;
    atlas.src = 'img/battle-data.png';
    const replaceDraft = () => snapshot() === baseline || confirm('当前修改尚未保存，确定替换地图？');
    for (const tool of ['node','edge','erase']) mp('t-'+tool).onclick = () => setTool(tool);
    mp('deselect').onclick = () => selectNode(-1);
    mp('grid').onchange = drawMap;
    mp('duel').onclick = () => layout(2);
    mp('melee').onclick = () => layout(4);
    mp('undo').onclick = () => historyStep(undo,redo);
    mp('redo').onclick = () => historyStep(redo,undo);
    mp('connect').onclick = () => {
      const before = snapshot();
      components(state.map,true);
      state.edgeFrom = -1;
      record(before);
    };
    for (const [input,key] of [[ui.mpBase,'baseLevel'],[ui.mpCamp,'camp'],[ui.mpEnemy,'enemyRace']]) {
      input.onchange = () => {
        const before = snapshot();
        state.map[key] = +input.value;
        if (key === 'camp' && !selected()) ui.mpColor.value = camps[state.map.camp];
        if (races[state.map.enemyRace] === camps[state.map.camp]) {
          state.map.enemyRace = state.map.camp === 1 ? 2 : 3;
          ui.mpEnemy.value = state.map.enemyRace;
        }
        record(before);
      };
    }
    ui.mpName.oninput = () => {
      const before = snapshot();
      state.map.name = ui.mpName.value;
      record(before);
    };
    for (const [input,key] of [[ui.mpType,'type'],[ui.mpColor,'color']]) input.onchange = () => {
      const before = snapshot();
      if (selected()) selected()[key] = input.value;
      else state.tool = 'node';
      state.edgeFrom = -1;
      record(before);
    };
    mp('preview').onclick = previewMap;
    mp('save').onclick = () => saveMapDraft(false);
    mp('copy').onclick = () => saveMapDraft(true);
    mp('new').onclick = () => { if (replaceDraft()) newMap(); };
    mp('load').onclick = () => {
      try {
        const id = +ui.mpSaved.value, d = parseMap(mapList()[id]);
        if (replaceDraft()) openMap(d,id);
      } catch (e) { mpStatus('载入失败：'+e.message); }
    };
    mp('export').onclick = () => {
      const a = el('a');
      a.href = URL.createObjectURL(new Blob([snapshot()],{type:'application/json'}));
      a.download = (state.map.name || 'map')+'.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href),5000);
    };
    mp('import').onclick = () => mp('file').click();
    mp('file').onchange = async e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (file.size > 512*1024) throw new Error('文件超过 512 KB');
        const d = parseMap(JSON.parse(await file.text()));
        if (replaceDraft()) openMap(d,null,true);
      } catch (err) { mpStatus('导入失败：'+err.message); }
    };
    bindCanvas();
    window.addEventListener('keydown', e => {
      if (trial && e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation(); returnToMap(); return;
      }
      if (state.mode !== 'map' || !ui.root.classList.contains('tk-ed-open') || drag ||
          e.target.matches?.('input,select,textarea') || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z' && !e.shiftKey) mp('undo').click();
        else if (key === 'y' || key === 'z') mp('redo').click();
        else if (key === 's') mp('save').click();
        else return;
      } else if (['1','2','3'].includes(key)) setTool(['node','edge','erase'][+key-1]);
      else if (key === 'escape') selectNode(-1);
      else if (key === 'delete' && selected()) {
        const before = snapshot();
        removeNode(state.selNode);
        record(before);
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },true);
  }


  // ---------- public API (read by lobby.js) ----------
  window.TakeoverNet = window.TakeoverNet || {};
  window.TakeoverNet.editor = {
    getMapDraft() { return state.map ? JSON.parse(snapshot()) : null; },
    endPreview() { returnToMap(); ui.root.classList.remove('tk-ed-open'); },
    getScenario() {
      if (!state.enabled || !state.draft) return null;
      return JSON.parse(JSON.stringify(state.draft));
    },
    isEnabled() { return state.enabled; },
  };

  function mount() {
    if (!document.getElementById('tk-editor')) buildUI();
    setMode('scen');
    const lobbyRoot = document.getElementById('tk-lobby');
    const panel = lobbyRoot && lobbyRoot.querySelector('.tk-panel');
    if (panel && !panel.querySelector('.tk-ed-open-btn')) {
      const btn = el('button', 'tk-ed-open-btn tk-ghost', '自定义开局 / 地图编辑器');
      btn.onclick = () => {
        ui.root.classList.add('tk-ed-open');
        if (state.mode === 'scen' && !state.nodes.length) switchLevel(+ui.level.value || 0).catch(e => status(e.message));
      };
      panel.insertBefore(btn, panel.querySelector('.tk-players'));
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
