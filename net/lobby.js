// Takeover 联机大厅 —— DOM 覆盖层：建房/加入/准备/选关/聊天/结算。
// 传输层用 client/multiplayer-client.js（JOIN/READY/LEVEL/HASH/CHAT/TICK...），
// 对局同步逻辑在 takeover.js 注入的 window.TakeoverNet.lockstep 中。
(function () {
  const LEVELS = [
    { id: 0, name: '兵临城下' },
    { id: 1, name: '浩劫降临' },
    { id: 2, name: '雷霆一击' },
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
  // 最近一次 LOBBY 的玩家快照：席位列变化时用它刷新徽章，避免整表重绘
  let lastPlayers = [];
  let lastState = '';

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
      if (ui.panel) ui.panel.classList.remove('tk-online');
    });
    ws.addEventListener('error', () => log('ws error (server running? npm start)'));
  }

  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  // diagnostics: console + server-side log (visible in the npm start terminal)
  function log(text) {
    console.log('[tk]', text);
    try { send({ type: 'LOG', clientId, text: String(text).slice(0, 500) }); } catch (e) { /* ws down */ }
  }

  function receiveLevel(msg) {
    if (!ui.levelSel || !Number.isInteger(msg.levelId)) return;
    if (msg.levelId >= 100 && msg.mapDef) {
      try { window.TakeoverNet.test.registerCustomMap(msg.mapDef,msg.levelId); }
      catch (e) { status('房间地图无效：' + e.message,'error'); return; }
      const label = (msg.levelId + 1) + '. 自定义·' + (msg.mapDef.name || '地图');
      const option = [...ui.levelSel.options].find(o => +o.value === msg.levelId);
      if (option) option.textContent = label;
      else ui.levelSel.add(new Option(label,msg.levelId));
    }
    ui.levelSel.value = String(msg.levelId);
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'PLAYER_JOINED':
        log('PLAYER_JOINED count=' + msg.playerCount);
        status('');
        break;
      case 'LOBBY': {
        const first = !inLobby, chosen = +ui.levelSel.value;
        inLobby = true;
        log('LOBBY code=' + msg.code + ' state=' + msg.state + ' players=[' +
          msg.players.map(p => (p.name || p.clientId) + (p.ready ? '*ready' : '')).join(', ') + ']');
        roomCode = msg.code;
        if (msg.levels && ui.levelSel) renderLevels(msg.levels);
        if (msg.hostSide != null) hostSide = msg.hostSide;
        if (msg.seats) seats = msg.seats;
        const publish = first && msg.players[0]?.clientId === clientId && chosen > 0;
        if (!publish) receiveLevel(msg);
        renderPlayers(msg.players, msg.state);
        if (publish) sendLevelSelection();
      }
        break;
      case 'LEVEL_SET':
        log('LEVEL_SET levelId=' + msg.levelId + ' hostSide=' + (msg.hostSide || 0) +
          (msg.scenario != null ? ' +custom-start' : '') + (msg.mapDef != null ? ' +map' : ''));
        receiveLevel(msg);
        hostSide = msg.hostSide || 0;
        if (msg.seats) seats = msg.seats;
        renderSides();
        renderSeats();
        if (msg.scenario != null) status('房主启用了自定义开局');
        else if (ui.status && ui.status.textContent === '房主启用了自定义开局') status('');
        break;
      case 'CHAT':
        appendChat(msg);
        break;
      case 'ERROR':
        log('SERVER ERROR: ' + msg.message);
        status('错误: ' + msg.message, 'error');
        break;
      case 'GAME_START':
        log('GAME_START seed=' + msg.seed + ' levelId=' + msg.levelId + ' clients=[' + msg.clients + '] myId=' + clientId);
        window.TakeoverNet.editor?.endPreview();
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
    if (!TK || !TK.lockstep) { log('FATAL: TakeoverNet bridge incomplete — takeover.js stale? hard-refresh (Ctrl+F5)'); status('游戏桥接未就绪', 'error'); return; }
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
      el.innerHTML = '<div class="tk-result-box"><span class="tk-result-kicker">战报</span>' +
        '<span class="tk-result-text"></span><div class="tk-result-sub">点击任意处返回游戏</div>' +
        '<div class="tk-result-actions">' +
        '<button class="tk-result-btn tk-result-primary" type="button">返回大厅</button>' +
        '<button class="tk-result-btn tk-result-copy" type="button">复制房间码</button>' +
        '</div></div>';
      document.body.appendChild(el);
      el.addEventListener('click', () => { el.style.display = 'none'; });
      // 返回大厅 = 整页重载：服务端在 MATCH_END 后已把房间复位回 waiting，
      // 重载后凭原房间码即可再次加入、重开一局，这是最稳的复位路径
      el.querySelector('.tk-result-primary').addEventListener('click', (ev) => {
        ev.stopPropagation();
        location.reload();
      });
      el.querySelector('.tk-result-copy').addEventListener('click', (ev) => {
        ev.stopPropagation();
        const btn = ev.currentTarget;
        const done = (msg) => { btn.textContent = msg; setTimeout(() => { btn.textContent = '复制房间码'; }, 1500); };
        if (!/^[A-Z0-9]{4}$/.test(roomCode || '')) { done('本局无房间码'); return; }
        navigator.clipboard && navigator.clipboard.writeText(roomCode)
          .then(() => done('已复制 ' + roomCode))
          .catch(() => done('复制失败'));
      });
    }
    el.querySelector('.tk-result-text').textContent = result === 'win' ? '胜利！' : '失败…';
    el.querySelector('.tk-result-box').className = 'tk-result-box ' + (result === 'win' ? 'tk-win' : 'tk-lose');
    const copyBtn = el.querySelector('.tk-result-copy');
    copyBtn.style.display = /^[A-Z0-9]{4}$/.test(roomCode || '') ? '' : 'none';
    el.style.display = 'flex';
  }

  function myCompanyId() {
    try { return window.TakeoverNet && window.TakeoverNet.test ? window.TakeoverNet.test.getCompanyId() : null; } catch (e) { return null; }
  }
  function myCompanyXp() {
    try { return window.TakeoverNet && window.TakeoverNet.test ? window.TakeoverNet.test.getCompanyXp() : null; } catch (e) { return null; }
  }
  function myLevels() {
    try { return window.TakeoverNet && window.TakeoverNet.test ? window.TakeoverNet.test.getLevelList().filter(l => !l.draftOnly) : null; } catch (e) { return null; }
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
      const local = myLevels() || [];
      const seen = new Set(merged.map(l => String(l.id)));
      (local || []).forEach(l => { if (!seen.has(String(l.id))) merged.push(l); });
    } catch (e) { }
    if (!merged.length) return;
    ui.levelSel.replaceChildren(...merged.filter(l => !l.draftOnly).map(l => new Option((l.id+1)+'. '+l.name,l.id)));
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
    if (!roster || roster.length < 2) { ui.seats.innerHTML = ''; refreshSeatBadges(); return; }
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
    head.className = 'tk-ed-hint tk-seats-head';
    head.innerHTML = `<span>阵营席位</span><em>${roster.length} 阵营 / ${playerCount} 名玩家</em>`;
    ui.seats.appendChild(head);
    roster.forEach((f) => {
      const row = document.createElement('div');
      row.className = 'tk-seat-row' + (isHost ? '' : ' tk-seat-locked');
      row.innerHTML = `<span class="tk-seat-name"><i class="tk-seat-pip"></i>${f.name}</span>`;
      const pip = row.querySelector('.tk-seat-pip');
      pip.style.background = ['', '#b289ff', '#67c967', '#ff7067', '#63baff'][f.race] || '';
      pip.style.boxShadow = 'none';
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
    refreshSeatBadges();
  }


  function renderSides() {
    // the seat editor below carries faction assignment; hostSide (which roster
    // slot the host plays) now derives from the seats themselves
    if (seats && seats.length) hostSide = seats.indexOf('p1') === 0 ? 0 : 1;
  }

  // relays the host's whole selection: level + side + custom-start scenario
  function sendLevelSelection() {
    if (!inLobby || !isHost) return;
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
  // type: 'info'（默认，中性提示）| 'error'（红）/ 'ok'（绿）
  function status(text, type) {
    if (!ui.status) return;
    ui.status.textContent = text || '';
    ui.status.dataset.type = text ? (type || 'info') : 'info';
    ui.status.classList.toggle('tk-status-on', !!text);
  }

  // 按 clientId 取稳定色相 → 头像色块（同一个人每次进房颜色一致）
  function avatarHue(id) {
    let h = 0;
    const s = String(id || '?');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }

  function seatInfoFor(i) {
    try {
      if (!seats) return null;
      const idx = seats.indexOf('p' + (i + 1));
      if (idx < 0) return null;
      const roster = window.TakeoverNet.test.getLevelSeats(+(ui.levelSel.value || 0));
      const faction = roster && roster[idx] ? roster[idx].name : '';
      return { label: '玩家' + (i + 1), faction };
    } catch (e) { return null; }
  }

  // 席位列改动后只打补丁刷新徽章，不重排整个玩家表
  function refreshSeatBadges() {
    if (!ui.players) return;
    [...ui.players.children].forEach((li, i) => {
      const slot = li.querySelector('.tk-seat-badge');
      if (!slot) return;
      const info = seatInfoFor(i);
      slot.textContent = info ? info.label : '—';
      slot.hidden = !info;
      slot.title = info && info.faction ? '所在阵营：' + info.faction : '';
      const fac = li.querySelector('.tk-player-faction');
      if (fac) { fac.textContent = info && info.faction ? info.faction : ''; fac.hidden = !(info && info.faction); }
    });
  }

  function renderPlayers(players, state) {
    if (!ui.players) return;
    lastPlayers = players || [];
    lastState = state || '';
    ui.players.innerHTML = '';
    const readyCount = lastPlayers.filter(p => p.ready).length;
    players.forEach((p, i) => {
      const isMe = p.clientId === clientId;
      const name = p.name || ('玩家' + (i + 1));
      const li = document.createElement('li');
      li.className = 'tk-player' + (p.ready ? ' tk-ready' : '') + (isMe ? ' tk-me' : '');
      li.dataset.idx = String(i);

      const av = document.createElement('span');
      av.className = 'tk-avatar';
      av.style.setProperty('--tk-av-h', avatarHue(p.clientId));
      av.textContent = String(name).trim().charAt(0) || '?';

      const main = document.createElement('span');
      main.className = 'tk-player-main';
      const nameEl = document.createElement('span');
      nameEl.className = 'tk-player-name';
      nameEl.textContent = name;
      if (isMe) {
        const me = document.createElement('em');
        me.className = 'tk-me-tag';
        me.textContent = '你';
        nameEl.appendChild(me);
      }
      const meta = document.createElement('span');
      meta.className = 'tk-player-meta';
      if (i === 0) {
        const hostBadge = document.createElement('span');
        hostBadge.className = 'tk-badge tk-badge-host';
        hostBadge.textContent = '房主';
        meta.appendChild(hostBadge);
      }
      const seatBadge = document.createElement('span');
      seatBadge.className = 'tk-badge tk-badge-seat tk-seat-badge';
      seatBadge.textContent = '—';
      seatBadge.hidden = true;
      meta.appendChild(seatBadge);
      const faction = document.createElement('span');
      faction.className = 'tk-player-faction';
      faction.hidden = true;
      meta.appendChild(faction);
      main.appendChild(nameEl);
      main.appendChild(meta);

      const st = document.createElement('span');
      st.className = 'tk-player-state';
      st.innerHTML = '<i class="tk-state-dot"></i>';
      const stText = document.createElement('b');
      stText.className = 'tk-state-text';
      stText.textContent = p.ready ? '已准备' : '待命';
      st.appendChild(stText);

      li.appendChild(av);
      li.appendChild(main);
      li.appendChild(st);
      ui.players.appendChild(li);
    });
    isHost = players.length > 0 && players[0].clientId === clientId;
    playerCount = Math.max(2, players.length);
    if (ui.levelSel) ui.levelSel.disabled = !isHost;
    if (ui.panel) {
      ui.panel.classList.toggle('tk-in-room', !!roomCode && players.length > 0);
      ui.panel.classList.toggle('tk-is-host', isHost);
    }
    if (ui.count) ui.count.textContent = players.length ? `${readyCount}/${players.length} 就绪` : '等待加入';
    if (ui.hostNote) ui.hostNote.hidden = isHost;
    renderSides();
    renderSeats();
    refreshSeatBadges();
    if (ui.codeSpan) ui.codeSpan.textContent = roomCode || '----';
    if (state === 'playing') hidePanel();
  }

  function appendChat(msg) {
    if (!ui.chatLog) return;
    const mine = msg.clientId === clientId;
    const known = lastPlayers.find(p => p.clientId === msg.clientId);
    const who = mine ? '我' : (known && known.name ? known.name : msg.clientId);
    const line = document.createElement('div');
    line.className = 'tk-chat-line' + (mine ? ' tk-chat-mine' : '');
    const head = document.createElement('span');
    head.className = 'tk-chat-who';
    head.textContent = who;
    const body = document.createElement('span');
    body.className = 'tk-chat-text';
    body.textContent = msg.text;
    line.appendChild(head);
    line.appendChild(body);
    ui.chatLog.appendChild(line);
    ui.chatLog.scrollTop = ui.chatLog.scrollHeight;
  }

  // 房间码复制：clipboard 不可用（非 https / 无权限）时退化为选中文本
  let copyTimer = null;
  async function copyRoomCode() {
    const code = (ui.codeSpan && ui.codeSpan.textContent || '').trim();
    if (!/^[A-Z0-9]{4}$/.test(code)) { status('先创建或加入房间，再复制房间码'); return; }
    let ok = false;
    try { await navigator.clipboard.writeText(code); ok = true; } catch (e) { ok = false; }
    if (!ok) {
      try {
        const range = document.createRange();
        range.selectNodeContents(ui.codeSpan);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        ok = true;
      } catch (e) { ok = false; }
    }
    if (!ui.copyBtn) return;
    ui.copyBtn.classList.add(ok ? 'tk-copied' : 'tk-copy-fail');
    if (ui.copyHint) ui.copyHint.textContent = ok ? '已复制' : '请手动复制';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      ui.copyBtn.classList.remove('tk-copied', 'tk-copy-fail');
      if (ui.copyHint) ui.copyHint.textContent = '点击复制';
    }, 1500);
    if (!ok) status('浏览器不允许自动复制，已选中房间码', 'error');
  }

  // 编辑器入口由本文件提供（editor.js 只在面板里找不到 .tk-ed-open-btn 时才注入）。
  // 它原本的绑定在插入按钮时一并做，这里等价复刻：打开面板 + 首次打开时拉一次关卡预览。
  function openEditor() {
    const ed = document.getElementById('tk-editor');
    if (!ed) { status('编辑器还没加载完，稍后再试', 'error'); return; }
    ed.classList.add('tk-ed-open');
    const hasPreview = !!ed.querySelector('.tk-sc-nrow, .tk-sc-qrow');
    if (!hasPreview) {
      const lv = ed.querySelector('.tk-sc-level');
      if (lv) lv.dispatchEvent(new Event('change'));
    }
  }

  function hidePanel() {
    if (ui.panel) {
      ui.panel.classList.remove('tk-open');
      if (ui.openBtn) ui.openBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function togglePanel(force) {
    if (!ui.panel) return;
    const open = force != null ? force : !ui.panel.classList.contains('tk-open');
    ui.panel.classList.toggle('tk-open', open);
    if (ui.openBtn) ui.openBtn.setAttribute('aria-expanded', String(open));
    if (open && ui.name && !ui.name.value) ui.name.focus();
  }

  function buildUI() {
    const root = document.createElement('div');
    root.id = 'tk-lobby';
    root.innerHTML = `
      <button class="tk-open-btn" aria-expanded="false" aria-controls="tk-lobby-panel">
        <svg class="tk-open-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2l8 2.9v5.6c0 4.9-3.3 9.3-8 10.9-4.7-1.6-8-6-8-10.9V5.1l8-2.9zm0 2.4L6 6.7v4c0 3.7 2.4 7.1 6 8.6 3.6-1.5 6-4.9 6-8.6v-4l-6-2.1z"/></svg>
        <span class="tk-open-label">联机对战</span>
      </button>
      <div class="tk-panel" id="tk-lobby-panel" role="dialog" aria-label="联机对战大厅">
        <header class="tk-head">
          <div class="tk-head-titles">
            <span class="tk-eyebrow">TAKEOVER · WAR ROOM</span>
            <h3>联机对战</h3>
          </div>
          <div class="tk-head-actions">
            <button class="tk-collapse" type="button" aria-label="折叠面板" aria-expanded="true" title="折叠 / 展开">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <button class="tk-close" type="button" aria-label="关闭面板" title="关闭">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
        </header>

        <div class="tk-body">
          <section class="tk-sec tk-sec-id">
            <label class="tk-field">
              <span class="tk-label">指挥官代号</span>
              <input class="tk-name" maxlength="12" placeholder="昵称">
            </label>
            <div class="tk-actions">
              <button class="tk-create" type="button">创建房间</button>
              <span class="tk-or">或</span>
              <div class="tk-join-group">
                <input class="tk-join-code" maxlength="4" placeholder="房间码" inputmode="text" autocomplete="off" spellcheck="false">
                <button class="tk-join tk-ghost" type="button">加入</button>
              </div>
            </div>
          </section>

          <section class="tk-sec tk-sec-room">
            <div class="tk-code-block">
              <span class="tk-label">房间码</span>
              <button class="tk-copy" type="button" title="点击复制房间码">
                <span class="tk-code">----</span>
                <span class="tk-copy-hint">点击复制</span>
              </button>
            </div>

            <div class="tk-sec-head"><span>战场</span><em class="tk-host-note" hidden>仅房主可选择</em></div>
            <select class="tk-level"></select>
            <button class="tk-ed-open-btn tk-ghost" type="button">自定义开局 / 地图编辑器</button>
            <button class="tk-update-btn tk-ghost" type="button">更新公告</button>
            <div class="tk-seats"></div>
          </section>

          <section class="tk-sec tk-sec-players">
            <div class="tk-sec-head"><span>参战者</span><em class="tk-count">等待加入</em></div>
            <ul class="tk-players"></ul>
            <p class="tk-empty">还没有人加入 · 创建房间，或输入 4 位房间码加入</p>
          </section>

          <section class="tk-sec tk-sec-chat">
            <div class="tk-sec-head"><span>战前简报</span><em>Enter 发送</em></div>
            <div class="tk-chat"></div>
            <input class="tk-chat-in" maxlength="200" placeholder="与对手商定战场…">
          </section>
        </div>

        <footer class="tk-foot">
          <div class="tk-primary-row">
            <button class="tk-ready-btn" type="button">准备出击</button>
            <button class="tk-leave tk-ghost" type="button">退出</button>
          </div>
        </footer>

        <div class="tk-status" role="status" aria-live="polite" data-type="info"></div>
      </div>`;
    document.body.appendChild(root);

    ui = {
      root,
      panel: root.querySelector('.tk-panel'),
      openBtn: root.querySelector('.tk-open-btn'),
      name: root.querySelector('.tk-name'),
      codeSpan: root.querySelector('.tk-code'),
      copyBtn: root.querySelector('.tk-copy'),
      copyHint: root.querySelector('.tk-copy-hint'),
      joinCode: root.querySelector('.tk-join-code'),
      levelSel: root.querySelector('.tk-level'),
      seats: root.querySelector('.tk-seats'),
      players: root.querySelector('.tk-players'),
      count: root.querySelector('.tk-count'),
      hostNote: root.querySelector('.tk-host-note'),
      chatLog: root.querySelector('.tk-chat'),
      chatIn: root.querySelector('.tk-chat-in'),
      status: root.querySelector('.tk-status'),
    };
    ui.name.value = '玩家' + Math.floor(100 + Math.random() * 900);

    ui.openBtn.onclick = () => {
      togglePanel();
      connect();
    };

    root.querySelector('.tk-close').onclick = () => hidePanel();

    const collapseBtn = root.querySelector('.tk-collapse');
    collapseBtn.onclick = () => {
      const collapsed = ui.panel.classList.toggle('tk-collapsed');
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    };

    renderLevels(myLevels() || LEVELS);
    ui.copyBtn.onclick = copyRoomCode;
    ui.joinCode.oninput = () => { ui.joinCode.value = ui.joinCode.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
    ui.joinCode.onkeydown = (e) => { if (e.key === 'Enter') root.querySelector('.tk-join').click(); };
    root.querySelector('.tk-ed-open-btn').onclick = openEditor;
    root.querySelector('.tk-update-btn').onclick = () => {
      if (window.showUpdatePopup) window.showUpdatePopup();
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
      if (!/^[A-Z0-9]{4}$/.test(code)) { status('请输入 4 位房间码', 'error'); return; }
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
    ui.levelSel.onchange = () => { renderSeats(); sendLevelSelection(); };
    const readyBtn = root.querySelector('.tk-ready-btn');
    readyBtn.onclick = (e) => {
      // every player needs a faction: roster must cover the player count
      try {
        const roster = window.TakeoverNet.test.getLevelSeats(+ui.levelSel.value);
        if (roster && roster.length && roster.length < playerCount) {
          status('阵营不足：该关卡只有 ' + roster.length + ' 个阵营，当前房间 ' + playerCount + ' 名玩家', 'error');
          return;
        }
      } catch (err) { }
      send({ type: 'READY', clientId, mode: 'pvp' });
      e.target.disabled = true;
      e.target.textContent = '已准备 · 等待中';
      e.target.classList.add('tk-waiting');
      status('已准备，等待对手…', 'ok');
    };

    root.querySelector('.tk-leave').onclick = () => {
      if (ws) ws.close();
      hidePanel();
      ui.chatLog.innerHTML = '';
      readyBtn.disabled = false;
      readyBtn.textContent = '准备出击';
      readyBtn.classList.remove('tk-waiting');
      status('');
    };

    ui.chatIn.onkeydown = (e) => {
      if (e.key === 'Enter' && ui.chatIn.value.trim()) {
        send({ type: 'CHAT', clientId, text: ui.chatIn.value.trim() });
        ui.chatIn.value = '';
      }
    };

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ui.panel.classList.contains('tk-open')) hidePanel();
    });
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
