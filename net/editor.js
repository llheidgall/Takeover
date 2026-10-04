// Takeover 自定义开局编辑器 —— DOM 覆盖层：选关预览、双方开局资源、
// 节点归属、初始驻军；产出 scenario JSON，随大厅 LEVEL 消息中继，
// 对局两端在战斗初始化时确定性应用（见 bridge.js TK.applyScenario）。
(function () {
  const UNITS = ['步兵', '弓箭手', '骑兵', '攻城', '魔法'];   // CombatUnitData id 0-4
  const LS_KEY = 'tk-scenarios';

  const state = {
    draft: null,        // { v:1, levelId, gold:[..], mana:[..], nodes:[{id,owner}], squads:[{node,owner,unit,n}] }
    enabled: false,
    nodes: [],          // preview key nodes [{id, side}]
    sides: null,        // [{side,name}] of the current level
    busy: false,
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

  // ---------- preview ----------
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

  async function preview(levelId) {
    const T = TK();
    if (!T || !T.test) throw new Error('游戏桥接未就绪');
    if (T.lockstep.inMatch) throw new Error('对局中不可编辑');
    T.lockstep.stop();
    T.activate({
      levelId, team: 0, seed: 1, startInMs: 30,
      scenario: state.enabled && state.draft && state.draft.levelId === levelId ? state.draft : null,
    });
    await waitFor(() => T.level && T.level.lockAI === true, 45000);
    state.nodes = T.test.getEditorNodes();
    try { state.sides = T.test.getLevelSides(levelId); } catch (e) { state.sides = null; }
  }

  // ---------- persistence ----------
  function savedList() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveLocal(name, sc) {
    const all = savedList();
    all[name] = sc;
    localStorage.setItem(LS_KEY, JSON.stringify(all));
  }

  // ---------- UI ----------
  let ui = {};

  function buildUI() {
    const root = el('div');
    root.id = 'tk-editor';
    root.innerHTML = `
      <div class="tk-ed-box">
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
        <button class="tk-sc-close">关闭</button>
      </div>`;
    document.body.appendChild(root);

    ui = {
      root,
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
    };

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

    refreshSaved();
    fillLevelSelect();
  }

  function fillLevelSelect() {
    let levels = null;
    try { levels = TK().test.getLevelList(); } catch (e) { }
    ui.level.innerHTML = (levels || []).map(l => `<option value="${l.id}">${l.id + 1}. ${l.name}</option>`).join('');
  }

  function refreshSaved() {
    ui.saved.innerHTML = Object.keys(savedList()).map(n => `<option>${n}</option>`).join('');
  }

  function status(t) { ui.status.textContent = t; }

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

  // level switch / re-preview: rebuild node table, refresh squads' node options
  async function switchLevel(levelId) {
    if (state.busy) return;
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

  // notify the lobby so the host's selection (level + scenario) is relayed
  function sendToRoom() {
    if (window.__tkLobbySendLevel) window.__tkLobbySendLevel();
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
    const lobbyRoot = document.getElementById('tk-lobby');
    const panel = lobbyRoot && lobbyRoot.querySelector('.tk-panel');
    if (panel && !panel.querySelector('.tk-ed-open-btn')) {
      const btn = el('button', 'tk-ed-open-btn tk-ghost', '自定义开局编辑器');
      btn.onclick = () => {
        ui.root.classList.add('tk-ed-open');
        if (!state.nodes.length) switchLevel(+ui.level.value || 0).catch(e => status(e.message));
      };
      panel.insertBefore(btn, panel.querySelector('.tk-players'));
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
