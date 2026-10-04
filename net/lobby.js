// Takeover 联机大厅 —— DOM 覆盖层：建房/加入/准备/选关/聊天/结算。
// 传输层用 client/multiplayer-client.js（JOIN/READY/LEVEL/HASH/CHAT/TICK...），
// 对局同步逻辑在 takeover.js 注入的 window.TakeoverNet.lockstep 中。
(function () {
  const LEVELS = [
    { id: 0, name: '帝国再临' },
    { id: 1, name: '复仇' },
    { id: 2, name: '进军大陆' },
  ];
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const genCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

  let ws = null;
  let inLobby = false;
  let clientId = null;
  let myName = null;
  let roomCode = null;
  let isHost = false;
  let ui = {};

  function connect() {
    if (ws && ws.readyState === 1) return;
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(proto + location.host + '/ws');
    ws.addEventListener('open', () => log('ws connected to ' + location.host));
    ws.addEventListener('message', e => handleServerMessage(JSON.parse(e.data)));
    ws.addEventListener('close', (ev) => {
      log('ws closed code=' + ev.code + ' inMatch=' + (window.TakeoverNet ? TakeoverNet.lockstep.inMatch : '?'));
      if (window.TakeoverNet && window.TakeoverNet.lockstep.inMatch) {
        alert('网络断开，对局结束');
        location.reload();
      }
    });
    ws.addEventListener('error', () => log('ws error (server running? npm start)'));
  }

  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  // diagnostics: console + server-side log (visible in the npm start terminal)
  function log(text) {
    console.log('[tk]', text);
    try { send({ type: 'LOG', clientId, text: String(text).slice(0, 500) }); } catch (e) { /* ws down */ }
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'PLAYER_JOINED':
        log('PLAYER_JOINED count=' + msg.playerCount);
        status('');
        break;
      case 'LOBBY':
        inLobby = true;
        log('LOBBY code=' + msg.code + ' state=' + msg.state + ' players=[' +
          msg.players.map(p => (p.name || p.clientId) + (p.ready ? '*ready' : '')).join(', ') + ']');
        roomCode = msg.code;
        if (msg.levels && ui.levelSel) renderLevels(msg.levels);
        if (msg.hostSide != null) hostSide = msg.hostSide;
        if (msg.seats) seats = msg.seats;
        renderPlayers(msg.players, msg.state);
        break;
      case 'LEVEL_SET':
        log('LEVEL_SET levelId=' + msg.levelId + ' hostSide=' + (msg.hostSide || 0) +
          (msg.scenario != null ? ' +custom-start' : '') + (msg.mapDef != null ? ' +map' : ''));
        // custom map: register the relayed def so the roster/seats and the
        // battle init see it, and make sure the dropdown has the entry
        if (msg.levelId >= 100 && msg.mapDef && window.TakeoverNet && window.TakeoverNet.test) {
          try { msg.mapDef.id = msg.levelId; window.TakeoverNet.test.registerCustomMap(msg.mapDef); } catch (e) { }
          if (ui.levelSel && ![...ui.levelSel.options].some(o => +o.value === msg.levelId)) {
            const opt = document.createElement('option');
            opt.value = String(msg.levelId);
            opt.textContent = (msg.levelId + 1) + '. ' + (msg.mapDef.name ? '自定义·' + msg.mapDef.name : '自定义地图');
            ui.levelSel.appendChild(opt);
          }
        }
        if (ui.levelSel) ui.levelSel.value = String(msg.levelId);
        hostSide = msg.hostSide || 0;
        if (msg.seats) seats = msg.seats;
        renderSides();
        renderSeats();
        if (msg.scenario != null) status('房主启用了自定义开局');
        else if (ui.status && ui.status.textContent === '房主启用了自定义开局') status('');
        break;
      case 'CHAT':
        if (ui.chatLog) {
          const line = document.createElement('div');
          line.textContent = (msg.clientId === clientId ? '我' : msg.clientId) + ': ' + msg.text;
          ui.chatLog.appendChild(line);
          ui.chatLog.scrollTop = ui.chatLog.scrollHeight;
        }
        break;
      case 'ERROR':
        log('SERVER ERROR: ' + msg.message);
        status('错误: ' + msg.message);
        break;
      case 'GAME_START':
        log('GAME_START seed=' + msg.seed + ' levelId=' + msg.levelId + ' clients=[' + msg.clients + '] myId=' + clientId);
        startMatch(msg);
        break;
      case 'TICK_BATCH':
        if (!handleServerMessage._sawBatch) { handleServerMessage._sawBatch = true; log('first TICK_BATCH frame=' + msg.frame + ' (relay works)'); }
        if (window.TakeoverNet) TakeoverNet.lockstep.setBatch(msg.frame, msg.actions);
        break;
      case 'HASH':
        if (window.TakeoverNet) TakeoverNet.lockstep.onRemoteHash(msg.frame, msg.hash);
        break;
      case 'MATCH_END': {
        log('MATCH_END raw=' + msg.result + ' from=' + msg.clientId);
        // report every match_end event from this page's own perspective
        const myResult = msg.clientId === clientId ? msg.result : (msg.result === 'win' ? 'lose' : 'win');
        if (window.TakeoverNet && TakeoverNet.onMatchEnd) TakeoverNet.onMatchEnd(myResult, msg.clientId);
        showResult(myResult);
        break;
      }
      case 'PLAYER_LEFT':
        log('PLAYER_LEFT ' + msg.clientId + ' inMatch=' + (window.TakeoverNet ? TakeoverNet.lockstep.inMatch : '?'));
        if (window.TakeoverNet && TakeoverNet.lockstep.inMatch) {
          alert('对手已离开，对局结束');
          location.reload();
        }
        break;
    }
  }

  function startMatch(msg) {
    const TK = window.TakeoverNet;
    if (!TK || !TK.lockstep) { log('FATAL: TakeoverNet bridge incomplete — takeover.js stale? hard-refresh (Ctrl+F5)'); status('游戏桥接未就绪'); return; }
    hidePanel();
    // team 0 plays the level's own side, team 1 its first enemy; the HOST's
    // pick (hostSide) assigns the sides, everyone else takes the remaining one
    const myIndex = Math.max(0, msg.clients.indexOf(clientId));
    const team = myIndex;   // join order; the seat claim uses clientIndex
    TK.lockstep.start(msg.seed, clientId);
    TK.lockstep.onSendTick = (frame, actions) => {
      if (!startMatch._sentTick) { startMatch._sentTick = true; log('first TICK sent frame=' + frame + ' actions=' + actions.length); }
      send({ type: 'TICK', clientId, frame, actions });
    };
    TK.lockstep.onSendHash = (frame, hash) => send({ type: 'HASH', clientId, frame, hash });
    TK.hooks.onCaptureDebug = (s) => log('capture: ' + s);
    TK.hooks.onBattleReady = (level) => {
      log('battle ready: lockAI=' + level.lockAI + ' nodes=' + (TK.keyNodeById ? TK.keyNodeById.size : '?') + ' frame=' + TK.lockstep.frame);
    };
    TK.hooks.onHeartbeat = (hb) => {
      log('heartbeat frame=' + hb.frame + ' (+' + hb.advanced + ')' +
        (hb.stalled ? ' SIM FROZEN' : '') + (hb.desynced ? ' DESYNCED' : '') + ' gold=' + hb.gold);
      if (hb.desynced && !TK.hooks._desyncReported) {
        TK.hooks._desyncReported = true;
        try {
          log('DESYNC SNAPSHOT parts=' + JSON.stringify(window.TakeoverNet.stateHashParts()));
        } catch (e) { }
      }
    };
    TK.hooks.onMissionOver = (win) => {
      log('mission over -> sending MATCH_END ' + (win ? 'win' : 'lose'));
      send({ type: 'MATCH_END', clientId, result: win ? 'win' : 'lose' });
    };
    log('activating battle levelId=' + msg.levelId + ' myIndex=' + myIndex + ' seats=[' + (msg.seats || []).join(',') + '] companyId=' + msg.companyId + ' xp=' + msg.companyXp + ' in ' + (msg.startInMs || 3000) + 'ms');
    TK.activate({ levelId: msg.levelId, team, clientIndex: myIndex, seed: msg.seed, companyId: msg.companyId, companyXp: msg.companyXp, scenario: msg.scenario || null, mapDef: msg.mapDef || null, seats: msg.seats || null, startInMs: msg.startInMs || 3000 });
    // watchdog: the reported "ready but game never starts" symptom — bark if the battle didn't come up
    setTimeout(() => {
      if (TK.lockstep.inMatch && !TK.level) {
        log('WARNING: battle not up ' + Math.round(((msg.startInMs || 3000) + 8000) / 1000) +
          's after GAME_START (active=' + TK.active + ', battleScr=' + !!TK.battleScr + ') — check console for [TakeoverNet] errors');
      }
    }, (msg.startInMs || 3000) + 8000);
  }

  function showResult(result) {
    let el = document.getElementById('tk-result');
    if (!el) {
      el = document.createElement('div');
      el.id = 'tk-result';
      el.innerHTML = '<div class="tk-result-box"><span class="tk-result-text"></span><div class="tk-result-sub">点击任意处返回游戏</div></div>';
      document.body.appendChild(el);
      el.addEventListener('click', () => { el.style.display = 'none'; });
    }
    el.querySelector('.tk-result-text').textContent = result === 'win' ? '胜利！' : '失败…';
    el.querySelector('.tk-result-box').className = 'tk-result-box ' + (result === 'win' ? 'tk-win' : 'tk-lose');
    el.style.display = 'flex';
  }

  function myCompanyId() {
    try { return window.TakeoverNet && window.TakeoverNet.test ? window.TakeoverNet.test.getCompanyId() : null; } catch (e) { return null; }
  }
  function myCompanyXp() {
    try { return window.TakeoverNet && window.TakeoverNet.test ? window.TakeoverNet.test.getCompanyXp() : null; } catch (e) { return null; }
  }
  function myLevels() {
    try { return window.TakeoverNet && window.TakeoverNet.test ? window.TakeoverNet.test.getLevelList() : null; } catch (e) { return null; }
  }
  // rebuild the level dropdown from a relayed/fetched list, keeping selection
  function renderLevels(levels) {
    if (!ui.levelSel) return;
    const cur = ui.levelSel.value;
    // merge the relayed list with this page's own — the local list may carry
    // custom maps the sender's save doesn't; dropping them would reset the
    // selection mid-lobby
    const merged = (levels || []).slice();
    try {
      const local = window.TakeoverNet.test.getLevelList();
      const seen = new Set(merged.map(l => String(l.id)));
      (local || []).forEach(l => { if (!seen.has(String(l.id))) merged.push(l); });
    } catch (e) { }
    if (!merged.length) return;
    ui.levelSel.innerHTML = merged.map(l => `<option value="${l.id}">${l.id + 1}. ${l.name}</option>`).join('');
    if (cur && merged.some(l => String(l.id) === cur)) ui.levelSel.value = cur;
  }

  // ---------- factions ----------
  // hostSide = which side of the level the HOST plays (0 = level's own side,
  // 1 = the level's first enemy); everyone else plays the remaining side
  let hostSide = 0;

  // seat assignment: one row per roster faction, each mapped to
  // 玩家1(房主) / 玩家2(对手) / 电脑 — relayed as `seats` and applied in the
  // battle init on both pages (extra factions become engine-AI driven)
  let seats = null;   // ['p1','p2','cpu',...] or null (= default p1/p2)

  let playerCount = 2;

  function renderSeats() {
    if (!ui.seats) return;
    const levelId = +(ui.levelSel.value || 0);
    let roster = null;
    try { roster = window.TakeoverNet.test.getLevelSeats(levelId); } catch (e) { }
    if (!roster || roster.length < 2) { ui.seats.innerHTML = ''; return; }
    if (!seats || seats.length !== roster.length) {
      seats = roster.map((_, i) => (i === 0 ? 'p1' : i === 1 ? 'p2' : 'cpu'));
    }
    const K = Math.max(2, Math.min(playerCount, 4));
    const opts = (v) => {
      let h = '';
      for (let i = 1; i <= K; i++) h += `<option value="p${i}">玩家${i}${i === 1 ? '（房主）' : ''}</option>`;
      if (roster.length > 2 || K < roster.length) h += '<option value="cpu">电脑</option>';
      return h.replace(`value="${v}"`, `value="${v}" selected`);
    };
    ui.seats.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'tk-ed-hint';
    head.textContent = `阵营席位（${roster.length} 阵营 / ${playerCount} 名玩家）：`;
    ui.seats.appendChild(head);
    roster.forEach((f) => {
      const row = document.createElement('div');
      row.className = 'tk-seat-row';
      row.innerHTML = `<span class="tk-seat-name">${f.name}</span>`;
      const sel = document.createElement('select');
      sel.className = 'tk-seat-sel';
      sel.innerHTML = opts(seats[f.idx]);
      sel.disabled = !isHost;
      sel.onchange = () => {
        const v = sel.value;
        const prev = seats.indexOf(v);
        const old = seats[f.idx];
        seats[f.idx] = v;
        if (prev >= 0 && prev !== f.idx) seats[prev] = old;   // swap holders
        // safety: exactly one p1 / one p2
        ['p1', 'p2'].forEach(tok => {
          const holders = seats.map((x, i) => [x, i]).filter(pr => pr[0] === tok);
          if (holders.length > 1) holders.slice(1).forEach(pr => { seats[pr[1]] = 'cpu'; });
          if (holders.length === 0) {
            for (let i = 0; i < seats.length; i++) {
              if (seats[i] !== (tok === 'p1' ? 'p2' : 'p1')) { seats[i] = tok; break; }
            }
          }
        });
        renderSeats();
        sendLevelSelection();
      };
      row.appendChild(sel);
      ui.seats.appendChild(row);
    });
  }


  function renderSides() {
    // the seat editor below carries faction assignment; hostSide (which roster
    // slot the host plays) now derives from the seats themselves
    if (seats && seats.length) hostSide = seats.indexOf('p1') === 0 ? 0 : 1;
  }

  // relays the host's whole selection: level + side + custom-start scenario
  function sendLevelSelection() {
    if (!inLobby) return;                    // edits before joining stay local
    let scenario = null;
    try { scenario = window.TakeoverNet.editor ? window.TakeoverNet.editor.getScenario() : null; } catch (e) { }
    // a scenario is authored for one level; enabling it pins the lobby to it
    if (scenario && Number.isInteger(scenario.levelId) && ui.levelSel) {
      ui.levelSel.value = String(scenario.levelId);
      renderSides();
    }
    // custom maps (id 100+) travel with their full definition
    let mapDef = null;
    if (+ui.levelSel.value >= 100) {
      try { mapDef = window.TakeoverNet.test.getCustomMapDef(+ui.levelSel.value); } catch (e) { }
    }
    send({ type: 'LEVEL', clientId, levelId: +ui.levelSel.value, hostSide, seats, scenario, mapDef });
  }

  // ---------- UI ----------
  function status(text) { if (ui.status) ui.status.textContent = text; }

  function renderPlayers(players, state) {
    if (!ui.players) return;
    ui.players.innerHTML = '';
    players.forEach((p, i) => {
      const li = document.createElement('li');
      if (p.ready) li.className = 'tk-ready';
      li.textContent = (p.clientId === clientId ? '★ ' : '') + (p.name || ('玩家' + (i + 1))) +
        (i === 0 ? '（房主）' : '') + (p.ready ? '  已准备' : '  未准备');
      ui.players.appendChild(li);
    });
    isHost = players.length > 0 && players[0].clientId === clientId;
    playerCount = Math.max(2, players.length);
    if (ui.levelSel) ui.levelSel.disabled = !isHost;
    renderSides();
    renderSeats();
    if (ui.codeSpan) ui.codeSpan.textContent = roomCode || '自动匹配';
    if (state === 'playing') hidePanel();
  }

  function hidePanel() {
    if (ui.panel) ui.panel.classList.remove('tk-open');
  }

  function buildUI() {
    const root = document.createElement('div');
    root.id = 'tk-lobby';
    root.innerHTML = `
      <button class="tk-open-btn">联机对战</button>
      <div class="tk-panel">
        <h3>联机对战</h3>
        <input class="tk-name" maxlength="12" placeholder="昵称">
        <div>
          <button class="tk-create">创建房间</button>
          <input class="tk-join-code" maxlength="4" placeholder="房间码" style="width:64px;display:inline-block">
          <button class="tk-join tk-ghost">加入</button>
        </div>
        <div>房间码: <span class="tk-code">----</span></div>
        <select class="tk-level">${(myLevels() || LEVELS).map(l => `<option value="${l.id}">${l.id + 1}. ${l.name}</option>`).join('')}</select>
        <div class="tk-seats"></div>
        <ul class="tk-players"></ul>
        <button class="tk-ready-btn">准备</button>
        <button class="tk-leave tk-ghost">退出</button>
        <div class="tk-chat"></div>
        <input class="tk-chat-in" maxlength="200" placeholder="聊天…">
        <div class="tk-status"></div>
      </div>`;
    document.body.appendChild(root);

    ui = {
      panel: root.querySelector('.tk-panel'),
      name: root.querySelector('.tk-name'),
      codeSpan: root.querySelector('.tk-code'),
      joinCode: root.querySelector('.tk-join-code'),
      levelSel: root.querySelector('.tk-level'),
      seats: root.querySelector('.tk-seats'),
      players: root.querySelector('.tk-players'),
      chatLog: root.querySelector('.tk-chat'),
      chatIn: root.querySelector('.tk-chat-in'),
      status: root.querySelector('.tk-status'),
    };
    ui.name.value = '玩家' + Math.floor(100 + Math.random() * 900);

    root.querySelector('.tk-open-btn').onclick = () => {
      ui.panel.classList.toggle('tk-open');
      connect();
    };

    root.querySelector('.tk-create').onclick = () => {
      myName = ui.name.value.trim() || '玩家';
      const code = genCode();
      connect();
      const go = () => send({ type: 'JOIN', clientId, roomCode: code, name: myName, companyId: myCompanyId(), companyXp: myCompanyXp(), levels: myLevels() });
      if (ws.readyState === 0) ws.addEventListener('open', go, { once: true }); else go();
      log('creating room ' + code + ' as ' + myName + ' companyId=' + myCompanyId());
      status('创建房间中…');
    };

    root.querySelector('.tk-join').onclick = () => {
      const code = ui.joinCode.value.trim().toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(code)) { status('请输入 4 位房间码'); return; }
      myName = ui.name.value.trim() || '玩家';
      connect();
      const go = () => send({ type: 'JOIN', clientId, roomCode: code, name: myName, companyId: myCompanyId(), companyXp: myCompanyXp(), levels: myLevels() });
      if (ws.readyState === 0) ws.addEventListener('open', go, { once: true }); else go();
      log('joining room ' + code + ' as ' + myName);
      status('加入房间中…');
    };

    // relays the host's whole selection: level + side + custom-start scenario
    // (the editor's draft, read live so editor edits re-send automatically)
    window.__tkLobbySendLevel = sendLevelSelection;
    ui.levelSel.onchange = sendLevelSelection;
    root.querySelector('.tk-ready-btn').onclick = (e) => {
      // every player needs a faction: roster must cover the player count
      try {
        const roster = window.TakeoverNet.test.getLevelSeats(+ui.levelSel.value);
        if (roster && roster.length && roster.length < playerCount) {
          status('阵营不足：该关卡只有 ' + roster.length + ' 个阵营，当前房间 ' + playerCount + ' 名玩家');
          return;
        }
      } catch (err) { }
      send({ type: 'READY', clientId, mode: 'pvp' });
      e.target.disabled = true;
      e.target.textContent = '已准备，等待对方…';
    };

    root.querySelector('.tk-leave').onclick = () => { if (ws) ws.close(); hidePanel(); };

    ui.chatIn.onkeydown = (e) => {
      if (e.key === 'Enter' && ui.chatIn.value.trim()) {
        send({ type: 'CHAT', clientId, text: ui.chatIn.value.trim() });
        ui.chatIn.value = '';
      }
    };
  }

  // 每个页面实例一个稳定的 clientId，JOIN 后服务器回 PLAYER_JOINED 确认
  clientId = 'p' + Math.random().toString(36).slice(2, 10);

  // forward page-level failures to the server console too (with stack)
  window.addEventListener('error', e => log('PAGE ERROR: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno +
    (e.error && e.error.stack ? '\nSTACK: ' + String(e.error.stack).slice(0, 1500) : '')));
  window.addEventListener('unhandledrejection', e =>
    log('PROMISE REJECTION: ' + (e.reason && e.reason.message ? e.reason.message : e.reason) +
      (e.reason && e.reason.stack ? '\nSTACK: ' + String(e.reason.stack).slice(0, 1500) : '')));

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildUI);
  else buildUI();
})();
