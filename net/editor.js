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
  const NODE_COLORS = [['green', '绿'], ['purple', '紫'], ['blue', '蓝'], ['red', '红']];
  const RACES = [[2, '瑞瓦迪斯帝国'], [3, '卡瑞米森部落'], [4, '艾斯得雷教会'], [1, '西利亚公国']];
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
    T.activate(cfg);
    await waitFor(() => T.level && T.level.lockAI === true, 45000);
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
          <h3>自定义地图</h3>
          <div class="tk-ed-row">
            名称: <input class="tk-mp-name" maxlength="12" style="width:110px" value="我的地图">
            地形: <select class="tk-mp-base"></select>
            己方: <select class="tk-mp-camp"></select>
            敌方: <select class="tk-mp-enemy"></select>
          </div>
          <div class="tk-ed-row tk-mp-tools">
            工具:
            <button class="tk-mp-t-node">摆节点</button>
            <button class="tk-mp-t-edge">连线</button>
            <button class="tk-mp-t-erase">删除</button>
            <span class="tk-ed-hint">节点类型:</span>
            <select class="tk-mp-type"></select>
            <span class="tk-ed-hint">归属:</span>
            <select class="tk-mp-color"></select>
          </div>
          <canvas class="tk-mp-canvas" width="720" height="440"></canvas>
          <div class="tk-mp-hint tk-ed-hint">摆节点：点画布放置 / 拖动已有节点 · 连线：先后点两个节点（再点一次取消连线）· 删除：点节点删除 · 至少要有一个双方各一的「城堡」</div>
          <div class="tk-ed-row">
            <button class="tk-mp-save">保存并加入关卡列表</button>
            <select class="tk-mp-saved"></select>
            <button class="tk-mp-load">载入</button>
            <button class="tk-mp-new">新建</button>
            <button class="tk-mp-preview">重新预览</button>
          </div>
          <div class="tk-mp-status tk-ed-hint"></div>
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
    ui.clear.onclick = () => { state.enabled = false; ui.en.checked = false; applyDraft(blankDraft(+ui.level.value || 0)); status('已清空'); };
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
    if (m === 'map') previewMap().catch(e => mpStatus(e.message));
  }

  // ================= scenario pane =================
  function fillLevelSelect() {
    let levels = null;
    try { levels = TK().test.getLevelList(); } catch (e) { }
    const opts = (levels || []).map(l => `<option value="${l.id}">${l.id + 1}. ${l.name}</option>`).join('');
    ui.level.innerHTML = opts;
    ui.mpBase.innerHTML = (levels || []).filter(l => l.id < 100).map(l => `<option value="${l.id + 1}">${l.id + 1}. ${l.name}</option>`).join('');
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

  function applyDraft(sc) {
    state.draft = JSON.parse(JSON.stringify(sc));
    state.enabled = true; ui.en.checked = true;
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
      state.draft.levelId = levelId;
      await preview(levelId);
      renderSideHeaders(); renderNodes(); renderSquads();
      sendToRoom();
      status('预览就绪（' + state.nodes.length + ' 个节点）');
    } catch (e) {
      status('预览失败: ' + e.message);
    }
    state.busy = false;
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
  function newMap() {
    state.map = { name: ui.mpName.value || '我的地图', baseLevel: +ui.mpBase.value || 19, camp: +ui.mpCamp.value || 0,
      enemyRace: +ui.mpEnemy.value || 3, nodes: [], edges: [] };
    state.mapId = null;
    state.selNode = -1; state.edgeFrom = -1;
    drawMap();
  }

  function fillMapSelects() {
    ui.mpCamp.innerHTML = [[0, '战役1·瑞瓦迪斯帝国'], [1, '战役2·卡瑞米森部落'], [2, '战役3·艾斯得雷教会']]
      .map(v => `<option value="${v[0]}">${v[1]}</option>`).join('');
    ui.mpEnemy.innerHTML = RACES.map(r => `<option value="${r[0]}">${r[1]}</option>`).join('');
    ui.mpType.innerHTML = NODE_TYPES.map(t => `<option value="${t[0]}">${t[1]}</option>`).join('');
    ui.mpColor.innerHTML = NODE_COLORS.map(c => `<option value="${c[0]}">${c[1]}</option>`).join('');
    ui.mpColor.value = 'red';
    refreshMapSaved();
  }

  function refreshMapSaved() {
    ui.mpSaved.innerHTML = Object.values(mapList()).map(d => `<option value="${d.id}">${d.name}</option>`).join('');
  }

  function wireMapPane() {
    ui.mpName.onchange = () => { if (state.map) state.map.name = ui.mpName.value || '我的地图'; };
    ui.mpBase.onchange = () => { if (state.map) { state.map.baseLevel = +ui.mpBase.value; scheduleMapPreview(); } };
    ui.mpCamp.onchange = () => { if (state.map) { state.map.camp = +ui.mpCamp.value; scheduleMapPreview(); } };
    ui.mpEnemy.onchange = () => { if (state.map) { state.map.enemyRace = +ui.mpEnemy.value; scheduleMapPreview(); } };
    for (const [cls, tool] of [['.tk-mp-t-node', 'node'], ['.tk-mp-t-edge', 'edge'], ['.tk-mp-t-erase', 'erase']]) {
      ui.root.querySelector(cls).onclick = () => { state.tool = tool; state.edgeFrom = -1; drawMap(); };
    }
    ui.mpType.onchange = () => { if (state.selByClick && state.selNode >= 0) { state.map.nodes[state.selNode].type = ui.mpType.value; scheduleMapPreview(); drawMap(); } };
    ui.mpColor.onchange = () => { if (state.selByClick && state.selNode >= 0) { state.map.nodes[state.selNode].color = ui.mpColor.value; scheduleMapPreview(); drawMap(); } };
    ui.canvas.onmousedown = onCanvasMouse;
    ui.canvas.onmousemove = onCanvasMove;
    ui.canvas.onmouseup = () => { state.dragging = false; };
    ui.root.querySelector('.tk-mp-save').onclick = saveMapDraft;
    ui.root.querySelector('.tk-mp-load').onclick = () => {
      const id = +ui.mpSaved.value;
      const def = mapList()[id];
      if (!def) return mpStatus('先选择一个已保存的地图');
      state.map = JSON.parse(JSON.stringify(def));
      state.mapId = def.id;
      ui.mpName.value = state.map.name;
      ui.mpBase.value = String(state.map.baseLevel);
      ui.mpCamp.value = String(state.map.camp);
      ui.mpEnemy.value = String(state.map.enemyRace);
      state.selNode = -1; state.edgeFrom = -1;
      drawMap();
      scheduleMapPreview();
      mpStatus('已载入地图 #' + def.id);
    };
    ui.root.querySelector('.tk-mp-new').onclick = () => { newMap(); mpStatus('新地图：先点画布摆节点'); };
    ui.root.querySelector('.tk-mp-preview').onclick = () => previewMap().catch(e => mpStatus(e.message));
  }

  function canvasPos(ev) {
    const r = ui.canvas.getBoundingClientRect();
    return { x: Math.round((ev.clientX - r.left) * (ui.canvas.width / r.width)),
             y: Math.round((ev.clientY - r.top) * (ui.canvas.height / r.height)) };
  }

  function nodeAt(p) {
    for (let i = state.map.nodes.length - 1; i >= 0; i--) {
      const n = state.map.nodes[i];
      if (Math.abs(n.x - p.x) < 16 && Math.abs(n.y - p.y) < 16) return i;
    }
    return -1;
  }

  function onCanvasMouse(ev) {
    if (!state.map) newMap();
    const p = canvasPos(ev);
    if (state.tool === 'node') {
      const hit = nodeAt(p);
      if (hit >= 0) { state.dragging = hit; state.selNode = hit; state.selByClick = true; }
      else {
        state.map.nodes.push({ id: (state.map.nodes.length + 1) * 10, x: p.x, y: p.y,
          type: ui.mpType.value, color: ui.mpColor.value, loc: 1 });
        state.selNode = state.map.nodes.length - 1;
        state.selByClick = false;      // the selects set defaults for NEW nodes;
        scheduleMapPreview();          // they only edit a node clicked explicitly
      }
      drawMap();
    } else if (state.tool === 'edge') {
      const hit = nodeAt(p);
      if (hit < 0) return;
      if (state.edgeFrom < 0) { state.edgeFrom = hit; drawMap(); return; }
      if (state.edgeFrom === hit) { state.edgeFrom = -1; drawMap(); return; }
      const a = state.map.nodes[state.edgeFrom].id, b = state.map.nodes[hit].id;
      const ei = state.map.edges.findIndex(e => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a));
      if (ei >= 0) state.map.edges.splice(ei, 1);
      else state.map.edges.push([String(a), String(b)]);
      state.edgeFrom = -1;
      drawMap();
      scheduleMapPreview();
    } else { // erase
      const hit = nodeAt(p);
      if (hit < 0) return;
      const id = state.map.nodes[hit].id;
      state.map.nodes.splice(hit, 1);
      state.map.edges = state.map.edges.filter(e => e[0] !== id && e[1] !== id);
      state.selNode = -1; state.edgeFrom = -1;
      drawMap();
      scheduleMapPreview();
    }
  }

  function onCanvasMove(ev) {
    if (state.dragging == null || state.dragging < 0 || !state.map) return;
    const n = state.map.nodes[state.dragging];
    if (!n) return;
    const p = canvasPos(ev);
    n.x = Math.max(14, Math.min(ui.canvas.width - 14, p.x));
    n.y = Math.max(14, Math.min(ui.canvas.height - 14, p.y));
    drawMap();
  }

  function drawMap() {
    const ctx = ui.canvas.getContext('2d');
    ctx.clearRect(0, 0, ui.canvas.width, ui.canvas.height);
    ctx.fillStyle = '#20242c';
    ctx.fillRect(0, 0, ui.canvas.width, ui.canvas.height);
    ctx.strokeStyle = '#2c313c';
    for (let x = 0; x < ui.canvas.width; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ui.canvas.height); ctx.stroke(); }
    for (let y = 0; y < ui.canvas.height; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(ui.canvas.width, y); ctx.stroke(); }
    // edges
    ctx.strokeStyle = '#c9b98a';
    ctx.lineWidth = 3;
    for (const e of (state.map ? state.map.edges : [])) {
      const a = state.map.nodes.find(n => n.id === +e[0]);
      const b = state.map.nodes.find(n => n.id === +e[1]);
      if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    }
    ctx.lineWidth = 1;
    // nodes
    for (let i = 0; i < (state.map ? state.map.nodes.length : 0); i++) {
      const n = state.map.nodes[i];
      ctx.beginPath();
      ctx.arc(n.x, n.y, 9, 0, Math.PI * 2);
      ctx.fillStyle = TYPE_COLOR[n.color] || '#999';
      ctx.fill();
      if (n.type === 'castle') { ctx.strokeStyle = '#ffd76f'; ctx.lineWidth = 3; ctx.stroke(); ctx.lineWidth = 1; }
      if (i === state.selNode) { ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(n.x, n.y, 13, 0, Math.PI * 2); ctx.stroke(); }
      if (i === state.edgeFrom) { ctx.strokeStyle = '#7f7'; ctx.beginPath(); ctx.arc(n.x, n.y, 13, 0, Math.PI * 2); ctx.stroke(); }
      ctx.fillStyle = '#eee';
      ctx.font = '10px sans-serif';
      ctx.fillText(String(i + 1), n.x - 4, n.y - 13);
    }
  }

  function validateMap(draft) {
    if (!draft || !draft.nodes || !draft.nodes.length) return '至少放一个节点';
    const castles = draft.nodes.filter(n => n.type === 'castle');
    if (castles.length < 2) return '至少要两个「城堡」节点（双方各一）';
    const colors = {};
    draft.nodes.forEach(n => { colors[n.color] = (colors[n.color] || 0) + 1; });
    if (Object.keys(colors).length < 2) return '节点归属至少要有双方两色（当前只有一色）';
    if ((draft.edges || []).length < 1) return '至少连一条路';
    return null;
  }

  async function previewMap() {
    if (state.busy || state.mode !== 'map' || !state.map) return;
    const err = validateMap(state.map);
    if (err) { mpStatus('尚未可预览：' + err); return; }
    state.busy = true;
    mpStatus('地图预览加载中…');
    try {
      const def = JSON.parse(JSON.stringify(state.map));
      const id = await TK().test.registerCustomMap(def);
      state.mapId = id;
      await preview(id, { mapDef: def });
      mpStatus('预览就绪：' + state.map.nodes.length + ' 节点 / ' + state.map.edges.length + ' 条路 · 保存后可在关卡列表选择');
    } catch (e) {
      mpStatus('预览失败: ' + e.message);
    }
    state.busy = false;
  }

  let mapPreviewTimer = null;
  function scheduleMapPreview() {
    clearTimeout(mapPreviewTimer);
    mapPreviewTimer = setTimeout(() => previewMap().catch(() => { }), 700);
  }

  function saveMapDraft() {
    if (!state.map) return mpStatus('没有可保存的地图');
    const err = validateMap(state.map);
    if (err) return mpStatus(err);
    let id = state.mapId;
    if (id == null) {
      const all = mapList();
      id = 100;
      while (all[id] != null) id++;
    }
    saveMap(id, state.map);
    state.mapId = id;
    refreshMapSaved();
    ui.mpSaved.value = String(id);
    // the lobby's level list is built from the same storage — refresh it
    try { TK().test.getLevelList(); } catch (e) { }
    const lv = document.querySelector('#tk-lobby .tk-level');
    if (lv) {
      let levels = null;
      try { levels = TK().test.getLevelList(); } catch (e) { }
      if (levels) lv.innerHTML = levels.map(l => `<option value="${l.id}">${l.id + 1}. ${l.name}</option>`).join('');
      lv.value = String(id);
      lv.dispatchEvent(new Event('change'));
    }
    mpStatus('已保存为关卡 #' + id + '，已为房主选中（对方加入后自动同步地图数据）');
  }

  // ---------- public API (read by lobby.js) ----------
  window.TakeoverNet = window.TakeoverNet || {};
  window.TakeoverNet.editor = {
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
