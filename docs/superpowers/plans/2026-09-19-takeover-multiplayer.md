# Takeover 联机模式（PvP）实施计划

> **执行状态（2026-10-02）：全部 10 个任务完成，单元 42/42 + E2E 6/6 全绿后合回 main。**
> 实现与计划存在结构性差异：传输层为 server/protocol.js + client/（JOIN/READY/TICK/HASH/CHAT/MATCH_END 大写消息、4 位房码建房加入），
> 客户端会话逻辑在注入桥接 net/bridge.js 的 TK.lockstep 中（非计划中的 net/client.js NetSession）；lockstep E2E 位于 tests/e2e/lockstep-determinism.mjs。
> 详见 git log 与 README。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 两名玩家通过本地 Node 服务器实时对战同一 Takeover 关卡（lockstep 指令同步），自测全绿后交付。

**Architecture:** Node 服务器（静态文件 + WebSocket 房间中转）+ 客户端 `net/` 模块（协议/会话/大厅 UI）+ 注入 `takeover.js` 尾部的桥接桩（在 `ApplicationMain.main();` 之后、IIFE 闭合之前插入，通过 `$hxClasses` 访问游戏类）。对局同步为定步长 lockstep：50ms/tick、指令延迟 2 tick 生效、seed PRNG、周期状态哈希检测 desync。

**Tech Stack:** Node.js ≥20（ESM、`node --test`、`ws`）、原生浏览器 JS（无构建步骤）、Playwright（chromium，E2E）。

**Spec:** `docs/superpowers/specs/2026-09-19-takeover-multiplayer-design.md`

## Global Constraints

- 服务器默认端口 8080，一个进程同时提供静态文件与 WebSocket（spec §2）。
- 客户端 net 代码为普通浏览器脚本（挂 `window`/`globalThis` 全局），**无打包器、无 TypeScript**。
- `takeover.js` 只允许通过 `tools/inject-bridge.mjs` 修改（幂等、带标记），插入点固定为 `ApplicationMain.main();` 之后；不得手改其他部分（spec §3）。
- 消息协议以 spec §4 为准（JSON）；`message.schema.json` 在 Task 3 更新为最终协议描述。
- tick = 50ms（20 tps），指令延迟 = 2 tick，状态哈希间隔 = 40 tick（spec §6）。
- 联机模式 MVP 仅支持 company 0 且敌方恰好 1 个的关卡（默认 0/1/2，Task 6 验证后固化清单）。
- 所有测试通过（`npm test` 单元 + `npm run test:e2e` E2E）才算任务完成；工作分支 `feature/multiplayer`，小步提交。
- Playwright chromium 已安装于 `~/.cache/ms-playwright`（chromium_headless_shell v1243），无需再下载。
- 游戏侧已钉死的事实（本计划直接引用，勿再考据）：`GameApp.instance()`（takeover.js:5795）、`CreateBattleScr(levelNum)`（:5853）、`ui_BattleScr.prototype.initBattleBlock`（:112608）、`level.lockAI`（:38743，true=关停敌方 AI）、`level.buyUnit(armyStat,keyNode)`（:39873）、`level.buildSupplyBuilding(node,type)`（:39784）、`level.castSpell(spellData,combotant)`（:40168）、`level.castUltimateSpell(combotant)`（:40205）、`level.sendToAttackFrom(keyNode,squad)`（:38916）、`battle_spell_SpellData.getSpellInfo(id)` 静态（:16859）、`battle_ArmyStat.<NAME>` 兵种常量、节点按种族归属 `seekCombotantByRace`（:38056）、胜负=`m_keyNodes` 全归 `m_playerDescription`（:37605-37621，MISSION_COMPLETE/FAILED）、`battle_stat_MissionStats.MISSION_ACTIVE`（:6579）。

## Review Focus

以下输入/故障类是 spec 隐含但常规任务测试未必覆盖的，最可能咬到真实使用者（按可能性排序）。每条已把测试钉到 owning task：

1. **加入不存在/已满/已开局的房间** → 客户端收到 `error` 消息并提示，服务器不崩（Task 3 步骤 1-4 的 `test_join_errors`）。
2. **对局中对手断线** → 服务器发 `opponent_left`，对端模拟冻结、弹窗提示、可回大厅，游戏无异常（Task 3 `test_opponent_left_relay` + Task 5 `test_stall_timeout_raises_opponent_gone`）。
3. **非法/未知类型/畸形 JSON 消息** → 丢弃 + console.warn，连接保持存活（Task 3 `test_malformed_messages_ignored` + Task 4 `test_decode_rejects_unknown_type`）。
4. **指令迟到（网络抖动）** → `advance()` 返回 0 冻结模拟等待，恢复后续跑，10 秒未到触发超时回调；绝不静默跳过某 tick（Task 5 `test_stall_freeze_resume` / `test_stall_timeout`）。
5. **未启用联机时桥接桩对单机的影响** → 桥接全部包装函数在非激活态直接调用原实现；Playwright 冒烟验证单机可开机进战斗（Task 6 `tests/e2e/regression-singleplayer.mjs`）。
6. **desync 哈希不一致** → 置位 `session.desynced` 并触发 `onDesync` 回调（Task 8 `test_hash_mismatch_flags_desync`）。

---

### Task 1: 项目脚手架 + 静态服务器 + WebSocket echo

**Files:**
- Create: `package.json`
- Modify: `.gitignore`（追加 node_modules）
- Create: `server/server.js`
- Test: `tests/unit/server-static.test.mjs`

**Interfaces:**
- Consumes: 无（首个任务）
- Produces: `startServer({rootDir, port}) -> {httpServer, wss, port}`（named export，Task 3 复用）；静态服务根目录=项目根；WS 路径 `/ws`；echo 逻辑 Task 3 替换为路由器。

- [x] **Step 1: 建立 package.json 与依赖**

```bash
git checkout -b feature/multiplayer
npm init -y >/dev/null
npm pkg set type=module
npm pkg set scripts.test="node --test tests/unit/"
npm pkg set scripts.start="node server/server.js"
npm pkg set scripts.test:e2e="node tests/e2e/run-all.mjs"
npm i ws
npm i -D playwright
printf 'node_modules/\n' >> .gitignore
```

`.gitignore` 追加后应包含（原有三行保留）：`node_modules/`。`package-lock.json` 提交入库。

- [x] **Step 2: 写失败测试**

`tests/unit/server-static.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import { startServer } from '../../server/server.js';
import WebSocket from 'ws';

test('serves index.html at / with correct mime', async () => {
  const srv = await startServer({ rootDir: new URL('../..', import.meta.url).pathname, port: 0 });
  const res = await fetch(`http://localhost:${srv.port}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /takeover\.js/);
  const res2 = await fetch(`http://localhost:${srv.port}/takeover.js`);
  assert.equal(res2.status, 200);
  assert.match(res2.headers.get('content-type'), /javascript/);
  srv.close();
});

test('websocket echoes json messages', async () => {
  const srv = await startServer({ rootDir: '.', port: 0 });
  const ws = new WebSocket(`ws://localhost:${srv.port}/ws`);
  await new Promise(r => ws.on('open', r));
  const echoed = new Promise(r => ws.on('message', d => r(JSON.parse(d.toString()))));
  ws.send(JSON.stringify({ type: 'ping', clientTime: 42 }));
  assert.deepEqual(await echoed, { type: 'ping', clientTime: 42 });
  ws.close();
  srv.close();
});
```

- [x] **Step 3: 跑测试确认失败**

Run: `node --test tests/unit/server-static.test.mjs`
Expected: FAIL（`Cannot find module '../../server/server.js'`）

- [x] **Step 4: 最小实现**

`server/server.js`：

```js
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.dat': 'application/octet-stream',
};

export function startServer({ rootDir, port = 8080 }) {
  const httpServer = http.createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (urlPath === '/') urlPath = '/index.html';
      const filePath = path.join(rootDir, urlPath);
      if (!filePath.startsWith(path.resolve(rootDir))) { res.writeHead(403).end(); return; }
      const data = await fs.readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404).end('not found'); }
  });
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  wss.on('connection', ws => {
    ws.on('message', data => {
      try { const msg = JSON.parse(data.toString()); ws.send(JSON.stringify(msg)); } // echo，Task 3 换成路由
      catch { /* Task 3 处理畸形消息 */ }
    });
  });
  return new Promise(resolve => httpServer.listen(port, () =>
    resolve({ httpServer, wss, port: httpServer.address().port, close: () => { wss.close(); httpServer.close(); } })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = path.resolve(import.meta.dirname, '..');
  startServer({ rootDir: root }).then(s => console.log(`Takeover server: http://localhost:${s.port}`));
}
```

- [x] **Step 5: 跑测试确认通过并提交**

Run: `node --test tests/unit/server-static.test.mjs` → PASS（2 tests）
```bash
git add package.json package-lock.json .gitignore server/server.js tests/unit/server-static.test.mjs
git commit -m "feat(net): static game server with websocket scaffold"
```

---

### Task 2: 房间状态机（server/rooms.js，纯逻辑）

**Files:**
- Create: `server/rooms.js`
- Test: `tests/unit/rooms.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces: `class RoomManager`：`join(lobbyId|null, conn) -> {lobbyId, error?}`；`conn = {id, name, send(msg), onClose(cb)}`；`setReady(connId, ready)`；`setLevel(connId, levelId)`；`chat(connId, text)`；`startIfReady(lobbyId)`；`levelOf(lobbyId)`。错误码：`ROOM_FULL`、`ROOM_NOT_FOUND`、`ALREADY_PLAYING`、`NOT_IN_ROOM`。`match_start` 载荷：`{type:'match_start', matchId, seed, levelId, players:[{playerId, team}], startInMs:3000}`。

- [x] **Step 1: 写失败测试**

`tests/unit/rooms.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import { RoomManager } from '../../server/rooms.js';

function fakeConn(id) {
  const sent = [];
  return { id, name: `p${id}`, sent, send: m => sent.push(m), close() {} };
}

test('create + second join + ready flow emits match_start to both', () => {
  const rm = new RoomManager();
  const a = fakeConn('A'), b = fakeConn('B');
  const r1 = rm.join(null, a);
  assert.ok(/^[A-Z2-9]{4}$/.test(r1.lobbyId));
  assert.equal(rm.join(r1.lobbyId, b).error, undefined);
  rm.setLevel('A', 7);                       // A 不在房间
  rm.setReady('A', true);
  rm.setReady('B', true);
  assert.equal(a.sent.length, 0);            // 没 ready 齐不发
  rm.setReady('A', true);                    // 重复 ready 幂等
  const code = r1.lobbyId;
  rm.setLevel(a.id, 2);
  rm.setReady(b.id, true); rm.setReady(a.id, false); rm.setReady(a.id, true);
  const starts = a.sent.filter(m => m.type === 'match_start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].levelId, 2);
  assert.equal(starts[0].players.length, 2);
  assert.deepEqual(starts[0].players.map(p => p.team).sort(), [0, 1]);
  assert.equal(typeof starts[0].seed, 'number');
  const bStart = b.sent.filter(m => m.type === 'match_start');
  assert.equal(bStart[0].seed, starts[0].seed);   // 同 seed 同关卡
  assert.equal(bStart[0].players.find(p => p.playerId === 'A').team, 0); // 创建者 team 0
});

test('join errors: not found / full / playing', () => {
  const rm = new RoomManager();
  const a = fakeConn('A');
  const { lobbyId } = rm.join(null, a);
  assert.equal(rm.join('ZZZZ', fakeConn('C')).error, 'ROOM_NOT_FOUND');
  const b = fakeConn('B'); rm.join(lobbyId, b);
  assert.equal(rm.join(lobbyId, fakeConn('C')).error, 'ROOM_FULL');
  rm.setReady(a.id, true); rm.setReady(b.id, true);
  assert.equal(rm.join(lobbyId, fakeConn('D')).error, 'ALREADY_PLAYING');
});

test('disconnect notifies opponent and frees room', () => {
  const rm = new RoomManager();
  const a = fakeConn('A'), b = fakeConn('B');
  const { lobbyId } = rm.join(null, a); rm.join(lobbyId, b);
  rm.disconnect(a.id);
  const notice = b.sent.find(m => m.type === 'opponent_left');
  assert.ok(notice);
  assert.equal(rm.join(lobbyId, fakeConn('E')).error, 'ROOM_NOT_FOUND');
});

test('lobby_update broadcast on membership/ready change', () => {
  const rm = new RoomManager();
  const a = fakeConn('A'), b = fakeConn('B');
  const { lobbyId } = rm.join(null, a); rm.join(lobbyId, b);
  const upd = b.sent.filter(m => m.type === 'lobby_update').pop();
  assert.equal(upd.state, 'waiting');
  assert.equal(upd.players.length, 2);
  assert.equal(upd.players[0].playerId, 'A');
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `node --test tests/unit/rooms.test.mjs` → FAIL（模块不存在）

- [x] **Step 3: 实现 rooms.js**

```js
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

export class RoomManager {
  constructor() { this.rooms = new Map(); }

  join(lobbyId, conn) {
    if (lobbyId == null) {
      let code; do { code = genCode(); } while (this.rooms.has(code));
      this.rooms.set(code, { players: [conn], state: 'waiting', levelId: 0, matchId: null });
      this.broadcast(code);
      return { lobbyId: code };
    }
    const room = this.rooms.get(lobbyId);
    if (!room) return { error: 'ROOM_NOT_FOUND' };
    if (room.state === 'playing') return { error: 'ALREADY_PLAYING' };
    if (room.players.length >= 2) return { error: 'ROOM_FULL' };
    room.players.push(conn);
    this.broadcast(lobbyId);
    return { lobbyId };
  }

  roomOf(connId) { for (const [code, r] of this.rooms) if (r.players.some(p => p.id === connId)) return [code, r]; return null; }

  broadcast(code, extra) {
    const room = this.rooms.get(code);
    const msg = { type: 'lobby_update', lobbyId: code, state: room.state,
      players: room.players.map((p, i) => ({ playerId: p.id, displayName: p.name, ready: !!p.ready, team: i })) };
    room.players.forEach(p => p.send(msg));
    if (extra) room.players.forEach(p => p.send(extra));
  }

  setReady(connId, ready) {
    const found = this.roomOf(connId); if (!found) return;
    const [, room] = found;
    const p = room.players.find(p => p.id === connId); p.ready = ready;
    this.broadcast(found[0]);
    if (room.state === 'waiting' && room.players.length === 2 && room.players.every(p => p.ready)) {
      room.state = 'playing';
      room.matchId = 'm' + Date.now().toString(36);
      const seed = (Math.random() * 0x7fffffff) | 0;
      const start = { type: 'match_start', matchId: room.matchId, seed, levelId: room.levelId,
        players: room.players.map((p, i) => ({ playerId: p.id, team: i })), startInMs: 3000 };
      room.players.forEach(p => p.send(start));
    }
  }

  setLevel(connId, levelId) {
    const found = this.roomOf(connId); if (!found) return;
    if (found[1].players[0].id !== connId) return;         // 仅 team 0（房主）可选关卡
    found[1].levelId = levelId;
    this.broadcast(found[0], { type: 'level_changed', levelId });
  }

  chat(connId, text) {
    const found = this.roomOf(connId); if (!found) return;
    const p = found[1].players.find(p => p.id === connId);
    found[1].players.forEach(c => c.send({ type: 'chat', text: String(text).slice(0, 200), playerId: connId, displayName: p.name }));
  }

  disconnect(connId) {
    const found = this.roomOf(connId); if (!found) return;
    const [code, room] = found;
    const other = room.players.find(p => p.id !== connId);
    this.rooms.delete(code);
    if (other) other.send({ type: 'opponent_left', reason: 'disconnect' });
  }

  relay(connId, msg) {
    const found = this.roomOf(connId); if (!found || found[1].state !== 'playing') return false;
    const other = found[1].players.find(p => p.id !== connId);
    if (!other) return false;
    other.send(msg); return true;
  }
}
```

- [x] **Step 4: 跑测试确认通过并提交**

Run: `node --test tests/unit/rooms.test.mjs` → PASS
```bash
git add server/rooms.js tests/unit/rooms.test.mjs
git commit -m "feat(net): room state machine with ready/start/disconnect"
```

---

### Task 3: 服务器消息路由（替换 echo）

**Files:**
- Create: `server/proto.js`
- Modify: `server/server.js`（echo → 路由）
- Modify: `message.schema.json`（更新为最终协议：本计划各消息形状）
- Test: `tests/unit/router.test.mjs`

**Interfaces:**
- Consumes: `RoomManager`（Task 2）
- Produces: `validate(msg) -> string|null`（非法原因；两端共用规则，Task 4 客户端实现相同规则）；服务器路由行为：`join_lobby{lobbyId,displayName}`、`ready{ready}`、`set_level{levelId}`、`chat{text}`、`input{tick,seq,commands}`、`state_hash{tick,hash}`、`match_end{matchId,results}`、`ping{clientTime}`；`input`/`state_hash`/`chat` 仅对局中转发给对手。

- [x] **Step 1: 写失败测试**

`tests/unit/router.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import { startServer } from '../../server/server.js';
import WebSocket from 'ws';

function dial(port) {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    const sent = [];
    ws.on('message', d => sent.push(JSON.parse(d.toString())));
    ws.on('open', () => resolve({ ws, sent, id: null }));
  });
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function nextMsg(sock, type, timeout = 2000) {
  const start = Date.now();
  while (!sock.sent.some(m => m.type === type)) {
    if (Date.now() - start > timeout) throw new Error(`timeout waiting ${type}; got ${JSON.stringify(sock.sent)}`);
    await wait(20);
  }
  return sock.sent.find(m => m.type === type);
}

test('full lobby flow: join, level, ready -> match_start both sides', async () => {
  const srv = await startServer({ rootDir: '.', port: 0 });
  const a = await dial(srv.port), b = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: null, displayName: '甲' }));
  const upd = await nextMsg(a, 'lobby_update');
  const code = upd.lobbyId;
  b.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: code, displayName: '乙' }));
  a.ws.send(JSON.stringify({ type: 'set_level', levelId: 2 }));
  await nextMsg(b, 'level_changed');
  a.ws.send(JSON.stringify({ type: 'ready', ready: true }));
  b.ws.send(JSON.stringify({ type: 'ready', ready: true }));
  const sa = await nextMsg(a, 'match_start'), sb = await nextMsg(b, 'match_start');
  assert.equal(sa.seed, sb.seed); assert.equal(sa.levelId, 2);
  srv.close();
});

test('input and state_hash relay to opponent only; match_end relay', async () => {
  const srv = await startServer({ rootDir: '.', port: 0 });
  const a = await dial(srv.port), b = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: null, displayName: 'a' }));
  const code = (await nextMsg(a, 'lobby_update')).lobbyId;
  b.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: code, displayName: 'b' }));
  a.ws.send(JSON.stringify({ type: 'ready', ready: true }));
  b.ws.send(JSON.stringify({ type: 'ready', ready: true }));
  await nextMsg(a, 'match_start');
  a.ws.send(JSON.stringify({ type: 'input', tick: 5, seq: 1, commands: [{ k: 'buy', unit: 'GUARDS_T1_W', node: 'n1' }] }));
  const got = await nextMsg(b, 'input');
  assert.equal(got.tick, 5);
  assert.equal(a.sent.filter(m => m.type === 'input').length, 0);  // 不回声
  a.ws.send(JSON.stringify({ type: 'state_hash', tick: 40, hash: 'deadbeef' }));
  await nextMsg(b, 'state_hash');
  a.ws.send(JSON.stringify({ type: 'match_end', matchId: 'm1', results: { players: [{ playerId: 'x', score: 1, win: true }] } }));
  await nextMsg(b, 'match_end');
  srv.close();
});

test('join errors surface as error messages', async () => {
  const srv = await startServer({ rootDir: '.', port: 0 });
  const c = await dial(srv.port);
  c.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: 'ZZZZ', displayName: 'x' }));
  const err = await nextMsg(c, 'error');
  assert.equal(err.code, 1); // ROOM_NOT_FOUND
  srv.close();
});

test('malformed and unknown messages are ignored, connection survives', async () => {
  const srv = await startServer({ rootDir: '.', port: 0 });
  const c = await dial(srv.port);
  c.ws.send('not json{{{');
  c.ws.send(JSON.stringify({ type: 'wat' }));
  c.ws.send(JSON.stringify({ type: 'input', tick: -1, seq: 0, commands: [] })); // 对局外+非法 tick
  await wait(150);
  assert.equal(c.ws.readyState, WebSocket.OPEN);
  srv.close();
});

test('opponent disconnect during play sends opponent_left', async () => {
  const srv = await startServer({ rootDir: '.', port: 0 });
  const a = await dial(srv.port), b = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: null, displayName: 'a' }));
  const code = (await nextMsg(a, 'lobby_update')).lobbyId;
  b.ws.send(JSON.stringify({ type: 'join_lobby', lobbyId: code, displayName: 'b' }));
  a.ws.send(JSON.stringify({ type: 'ready', ready: true }));
  b.ws.send(JSON.stringify({ type: 'ready', ready: true }));
  await nextMsg(a, 'match_start');
  b.ws.close();
  await nextMsg(a, 'opponent_left');
  srv.close();
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `node --test tests/unit/router.test.mjs` → FAIL（echo 行为不匹配）

- [x] **Step 3: 实现 proto.js + 路由**

`server/proto.js`：

```js
const ERR = { ROOM_FULL: 2, ROOM_NOT_FOUND: 1, ALREADY_PLAYING: 3, NOT_IN_ROOM: 4 };
const isInt = v => Number.isInteger(v);
export function validate(m) {
  if (!m || typeof m !== 'object' || typeof m.type !== 'string') return 'shape';
  switch (m.type) {
    case 'join_lobby': return (m.lobbyId === null || typeof m.lobbyId === 'string') && typeof m.displayName === 'string' ? null : 'join_lobby';
    case 'ready': return typeof m.ready === 'boolean' ? null : 'ready';
    case 'set_level': return isInt(m.levelId) && m.levelId >= 0 ? null : 'set_level';
    case 'chat': return typeof m.text === 'string' && m.text.length > 0 && m.text.length <= 200 ? null : 'chat';
    case 'input': return isInt(m.tick) && m.tick >= 0 && isInt(m.seq) && Array.isArray(m.commands) ? null : 'input';
    case 'state_hash': return isInt(m.tick) && typeof m.hash === 'string' ? null : 'state_hash';
    case 'match_end': return typeof m.matchId === 'string' && m.results && Array.isArray(m.results.players) ? null : 'match_end';
    case 'ping': return isInt(m.clientTime) ? null : 'ping';
    default: return 'unknown_type';
  }
}
export { ERR };
```

`server/server.js` 中 WS connection 处理替换为：

```js
  wss.on('connection', ws => {
    const conn = { id: 'p' + Math.random().toString(36).slice(2, 10), name: '玩家', ws,
      send: m => ws.readyState === 1 && ws.send(JSON.stringify(m)) };
    ws.on('message', data => {
      let m;
      try { m = JSON.parse(data.toString()); } catch { console.warn('[server] bad json'); return; }
      const bad = validate(m);
      if (bad) { console.warn('[server] invalid', bad); return; }
      switch (m.type) {
        case 'join_lobby': {
          conn.name = m.displayName.slice(0, 20) || conn.name;
          const r = rooms.join(m.lobbyId, conn);
          if (r.error) conn.send({ type: 'error', code: ERR[r.error], message: r.error });
          else conn.lobbyId = r.lobbyId;
          break;
        }
        case 'ready': rooms.setReady(conn.id, m.ready); break;
        case 'set_level': rooms.setLevel(conn.id, m.levelId); break;
        case 'chat': rooms.chat(conn.id, m.text); break;
        case 'input': case 'state_hash': case 'match_end': rooms.relay(conn.id, m); break;
        case 'ping': conn.send({ type: 'pong', clientTime: m.clientTime }); break;
      }
    });
    ws.on('close', () => rooms.disconnect(conn.id));
  });
```

（`server.js` 顶部 `import { RoomManager } from './rooms.js'; import { validate, ERR } from './proto.js';` 并 `const rooms = new RoomManager();`。）

`message.schema.json` 更新：以 Task 3 实现的消息形状重写该 JSON（join_lobby/lobby_update/ready/set_level/level_changed/chat/match_start/input/state_hash/match_end/opponent_left/ping/pong/error），删除未实现字段（snapshot/input_ack）。

- [x] **Step 4: 跑全部单元测试确认通过并提交**

Run: `npm test` → PASS（server-static + rooms + router）
```bash
git add server/proto.js server/server.js message.schema.json tests/unit/router.test.mjs
git commit -m "feat(net): message validation and room routing replace echo"
```

---

### Task 4: 客户端纯逻辑库（net/proto.js + net/rng.js + net/hash.js）

**Files:**
- Create: `net/proto.js`
- Create: `net/rng.js`
- Create: `net/hash.js`
- Test: `tests/unit/client-libs.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:（全部挂到 `globalThis.TKProto / TKRng / TKHash`，浏览器与 Node 双端可用）
  - `TKProto.encode(msg) -> string`、`TKProto.decode(str) -> msg|null`（未知 type/畸形 JSON → null）、`TKProto.validate(msg) -> string|null`（与 Task 3 服务器同规则）
  - `TKRng.mulberry32(seed) -> () => number`
  - `TKHash.fnv1a32(str) -> string`（8 位十六进制小写）

- [x] **Step 1: 写失败测试**

`tests/unit/client-libs.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import '../../net/proto.js';
import '../../net/rng.js';
import '../../net/hash.js';

test('proto roundtrip and rejection', () => {
  const msg = { type: 'input', tick: 3, seq: 1, commands: [{ k: 'buy', unit: 'GUARDS_T1_W', node: 'n1' }] };
  assert.deepEqual(TKProto.decode(TKProto.encode(msg)), msg);
  assert.equal(TKProto.decode('{oops'), null);
  assert.equal(TKProto.decode('{"type":"nonsense"}'), null);
  assert.equal(TKProto.validate({ type: 'ready', ready: 'yes' }), 'ready');
  assert.equal(TKProto.validate(msg), null);
});

test('mulberry32 deterministic and in range', () => {
  const a = TKRng.mulberry32(12345), b = TKRng.mulberry32(12345);
  const seqA = Array.from({ length: 100 }, a), seqB = Array.from({ length: 100 }, b);
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA.every(v => v >= 0 && v < 1));
  assert.notDeepEqual(seqA.slice(0, 10), Array.from({ length: 10 }, TKRng.mulberry32(999)));
});

test('fnv1a32 stable vectors', () => {
  assert.equal(TKHash.fnv1a32(''), '811c9dc5');
  assert.equal(TKHash.fnv1a32('a'), 'e40c292c');
  assert.equal(TKHash.fnv1a32('hello'), '4f9f2cab');
  assert.notEqual(TKHash.fnv1a32('hello'), TKHash.fnv1a32('hellp'));
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `node --test tests/unit/client-libs.test.mjs` → FAIL（模块不存在）

- [x] **Step 3: 实现三个文件**

`net/proto.js`：

```js
(function (root) {
  const KNOWN = ['join_lobby', 'lobby_update', 'ready', 'set_level', 'level_changed', 'chat',
    'match_start', 'input', 'state_hash', 'match_end', 'opponent_left', 'ping', 'pong', 'error'];
  const isInt = v => Number.isInteger(v);
  function validate(m) {
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return 'shape';
    if (!KNOWN.includes(m.type)) return 'unknown_type';
    switch (m.type) {
      case 'join_lobby': return (m.lobbyId === null || typeof m.lobbyId === 'string') && typeof m.displayName === 'string' ? null : 'join_lobby';
      case 'ready': return typeof m.ready === 'boolean' ? null : 'ready';
      case 'set_level': return isInt(m.levelId) && m.levelId >= 0 ? null : 'set_level';
      case 'chat': return typeof m.text === 'string' && m.text.length > 0 && m.text.length <= 200 ? null : 'chat';
      case 'input': return isInt(m.tick) && m.tick >= 0 && isInt(m.seq) && Array.isArray(m.commands) ? null : 'input';
      case 'state_hash': return isInt(m.tick) && typeof m.hash === 'string' ? null : 'state_hash';
      case 'match_end': return typeof m.matchId === 'string' && m.results && Array.isArray(m.results.players) ? null : 'match_end';
      case 'ping': return isInt(m.clientTime) ? null : 'ping';
      default: return null;
    }
  }
  root.TKProto = {
    encode: m => JSON.stringify(m),
    decode: s => { try { const m = JSON.parse(s); return KNOWN.includes(m && m.type) ? m : null; } catch { return null; } },
    validate,
  };
})(typeof window !== 'undefined' ? window : globalThis);
```

`net/rng.js`：

```js
(function (root) {
  root.TKRng = {
    mulberry32(seed) {
      let a = seed >>> 0;
      return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
```

`net/hash.js`：

```js
(function (root) {
  root.TKHash = {
    fnv1a32(str) {
      let h = 0x811c9dc5;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return (h >>> 0).toString(16).padStart(8, '0');
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
```

- [x] **Step 4: 跑测试确认通过并提交**

Run: `node --test tests/unit/client-libs.test.mjs` → PASS
```bash
git add net/proto.js net/rng.js net/hash.js tests/unit/client-libs.test.mjs
git commit -m "feat(net): client protocol codec, seeded prng, fnv1a hash"
```

---

### Task 5: 客户端会话与 lockstep 调度（net/client.js）

**Files:**
- Create: `net/client.js`
- Test: `tests/unit/netsession.test.mjs`

**Interfaces:**
- Consumes: `TKProto`（Task 4）
- Produces: `class TKNet.NetSession`（挂 `globalThis.TKNet`）：
  - `new NetSession({ send, onEvent })`：`send(msg)` 为出站函数；`onEvent(evt)` 收到 `{kind:'lobby_update'|'error'|'chat'|'level_changed'|'match_start'|'match_end'|'opponent_left'|'pong', ...}`；`feed(str)` 喂入服务器消息（解码+validate，非法丢弃 warn）。
  - 大厅 API：`join(displayName, lobbyId|null)`、`setReady(bool)`、`setLevel(id)`、`chat(text)`、`ping()`。
  - 对局 API：`beginMatch({seed, myTeam})`（内部 `rng=TKRng.mulberry32(seed)`，tick=0，清缓冲）；`enqueueCommand(cmd) -> {tick, seq}`（目标 tick=当前+2，自缓冲+出站）；`advance(dtSeconds) -> number`（累积真实时间，每 0.05s 一步、单帧至多 3 步；下一步指令未齐 → 0 并记录 `stallSince`；超过 10s 触发 `onEvent({kind:'opponent_gone'})` 一次）；`enterTick() -> {commands, tick}`（tick++，合并本地+远端该 tick 指令，按 `playerId,seq` 排序）；`random()`（=rng）；`feedRemoteInput(msg)`；`submitHash(tick, hash)` / `feedRemoteHash(msg)`（不匹配 → `desynced=true` + `onEvent({kind:'desync', tick})`，只触发一次）；`endMatch(result)`（发送 match_end，恢复初始态）；字段 `desynced`、`myTeam`、`tick`。

- [x] **Step 1: 写失败测试**

`tests/unit/netsession.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import '../../net/proto.js';
import '../../net/client.js';

function mk() {
  const out = [], events = [];
  const s = new TKNet.NetSession({ send: m => out.push(m), onEvent: e => events.push(e) });
  return { s, out, events };
}

test('tick scheduling: fixed 50ms steps, max 3 per frame, stall freeze', () => {
  const { s } = mk();
  s.beginMatch({ seed: 7, myTeam: 0 });
  assert.equal(s.advance(0.05), 1);
  assert.equal(s.advance(0.04), 0);
  assert.equal(s.advance(0.16), 3);            // 0.04+0.16=0.2 → 4 步，限 3
  assert.equal(s.advance(0.01), 1);            // 余量补 1 步
  assert.equal(s.tick, 5);
  // 指令未到 → 冻结
  s.enqueueCommand({ k: 'ult' });              // 目标 tick = 5+2 = 7（本地侧已备）
  s.advance(0.05); s.advance(0.05);            // tick 6, 7 前进需要远端 tick7 输入声明？见下
});

test('enterTick merges local+remote commands deterministically', () => {
  const { s } = mk();
  s.beginMatch({ seed: 7, myTeam: 0 });
  // 本地指令进 tick2
  const enq = s.enqueueCommand({ k: 'buy', unit: 'A', node: 'n1' });
  assert.equal(enq.tick, 2);
  // 远端（team1）同 tick 指令
  s.feedRemoteInput({ type: 'input', tick: 2, playerId: 'pB', seq: 9, commands: [{ k: 'ult' }] });
  for (let i = 0; i < 2; i++) s.advance(0.05);
  const { commands, tick } = s.enterTick();
  assert.equal(tick, 3);
  // 远端 playerId 排序在前（pA < pB 字典序）；同 tick 内按 (playerId, seq)
  assert.deepEqual(commands.map(c => c.k), ['buy', 'ult']);
});

test('stall waits for remote commands then resumes', () => {
  const { s } = mk();
  s.beginMatch({ seed: 7, myTeam: 0 });
  // 本地在 tick0 就为 tick2 排下指令；远端没发 → 到 tick2 边界应冻结
  s.enqueueCommand({ k: 'buy', unit: 'A', node: 'n1' });
  s.advance(0.05); s.advance(0.05);            // 现在已执行到 tick2 边界
  const steps = s.advance(0.05);
  assert.equal(steps, 0);                       // 冻结：远端 tick2 输入未到
  assert.ok(s.stallSince > 0);
  s.feedRemoteInput({ type: 'input', tick: 2, playerId: 'pB', seq: 1, commands: [] });
  assert.equal(s.advance(0.05), 1);             // 恢复
  assert.equal(s.stallSince, null);
});

test('stall over 10s raises opponent_gone once', async () => {
  const { s, events } = mk();
  s.beginMatch({ seed: 7, myTeam: 0 });
  s.enqueueCommand({ k: 'ult' });
  s.advance(0.05); s.advance(0.05);
  // 快进内部时钟：直接测试钩子
  s._testFastForwardStall(10.1);
  assert.equal(events.filter(e => e.kind === 'opponent_gone').length, 1);
  s._testFastForwardStall(5);
  assert.equal(events.filter(e => e.kind === 'opponent_gone').length, 1); // 只一次
});

test('hash mismatch flags desync once; match flags reset', () => {
  const { s, events } = mk();
  s.beginMatch({ seed: 7, myTeam: 0 });
  s.submitHash(40, 'aaaa');
  s.feedRemoteHash({ type: 'state_hash', tick: 40, hash: 'aaaa' });
  assert.equal(s.desynced, false);
  s.submitHash(80, 'bbbb');
  s.feedRemoteHash({ type: 'state_hash', tick: 80, hash: 'cccc' });
  assert.equal(s.desynced, true);
  assert.equal(events.filter(e => e.kind === 'desync').length, 1);
  s.feedRemoteHash({ type: 'state_hash', tick: 120, hash: 'zzzz' });
  assert.equal(events.filter(e => e.kind === 'desync').length, 1);  // 不重复
});

test('lobby api sends wire messages; feed dispatches events; malformed dropped', () => {
  const { s, out, events } = mk();
  s.join('玩家甲', null);
  assert.equal(out.at(-1).type, 'join_lobby');
  s.setReady(true); s.setLevel(2); s.chat('你好');
  assert.deepEqual(out.slice(-3).map(m => m.type), ['ready', 'set_level', 'chat']);
  s.feed('garbage{{');
  s.feed('{"type":"wat"}');
  s.feed('{"type":"error","code":1,"message":"ROOM_NOT_FOUND"}');
  assert.equal(events.filter(e => e.kind === 'error').length, 1);
  s.feed('{"type":"match_start","matchId":"m1","seed":9,"levelId":2,"players":[{"playerId":"pA","team":0},{"playerId":"pB","team":1}],"startInMs":3000}');
  assert.equal(events.at(-1).kind, 'match_start');
});
```

（注：`playerId` 排序规则固定为字典序，双方服务器分配的 id 保证可比。）

- [x] **Step 2: 跑测试确认失败**

Run: `node --test tests/unit/netsession.test.mjs` → FAIL

- [x] **Step 3: 实现 net/client.js**

```js
(function (root) {
  const TICK = 0.05, DELAY = 2, MAX_STEPS_PER_FRAME = 3, STALL_TIMEOUT_MS = 10000;

  class NetSession {
    constructor({ send, onEvent }) {
      this._send = send; this._onEvent = onEvent || (() => {});
      this.inMatch = false; this.myTeam = 0; this.tick = 0; this.myId = 'pA';
      this._rng = Math.random; this._acc = 0; this._seq = 0;
      this._local = new Map(); this._remote = new Map(); this._remoteTicks = new Set();
      this._lastRemoteTick = -1; this.stallSince = null; this._stallFired = false;
      this._hashes = new Map(); this.desynced = false; this._remoteHashes = new Map();
    }

    join(displayName, lobbyId) { this._send({ type: 'join_lobby', lobbyId: lobbyId ?? null, displayName }); }
    setReady(ready) { this._send({ type: 'ready', ready }); }
    setLevel(levelId) { this._send({ type: 'set_level', levelId }); }
    chat(text) { this._send({ type: 'chat', text }); }
    ping() { this._send({ type: 'ping', clientTime: Date.now() }); }

    feed(str) {
      const m = root.TKProto.decode(str);
      if (!m || root.TKProto.validate(m)) { console.warn('[net] dropped', str && str.slice(0, 80)); return; }
      switch (m.type) {
        case 'lobby_update': case 'error': case 'chat': case 'level_changed':
        case 'match_end': case 'opponent_left': case 'pong':
          this._onEvent({ kind: m.type, ...m }); break;
        case 'match_start':
          this.beginMatch({ seed: m.seed, myTeam: m.players.find(p => p.playerId === this.myId)?.team ?? 0 });
          this._onEvent({ kind: 'match_start', ...m }); break;
        case 'input': this.feedRemoteInput(m); break;
        case 'state_hash': this.feedRemoteHash(m); break;
      }
    }

    beginMatch({ seed, myTeam }) {
      this.inMatch = true; this.myTeam = myTeam; this.tick = 0; this._seq = 0; this._acc = 0;
      this._rng = root.TKRng.mulberry32(seed);
      this._local = new Map(); this._remote = new Map(); this._remoteTicks = new Set();
      this._lastRemoteTick = -1; this.stallSince = null; this._stallFired = false;
      this._hashes = new Map(); this._remoteHashes = new Map(); this.desynced = false;
    }

    random() { return this._rng(); }

    enqueueCommand(cmd) {
      const tick = this.tick + DELAY, seq = ++this._seq;
      if (!this._local.has(tick)) this._local.set(tick, []);
      this._local.get(tick).push({ playerId: this.myId, seq, ...cmd });
      this._send({ type: 'input', tick, seq, commands: [cmd] });
      return { tick, seq };
    }

    feedRemoteInput(m) {
      if (!this.inMatch || m.tick <= this._lastRemoteTick) return;   // 迟到/重复 → 丢弃并计数
      if (!this._remote.has(m.tick)) this._remote.set(m.tick, []);
      this._remote.get(m.tick).push(...m.commands.map(c => ({ playerId: m.playerId, seq: m.seq, ...c })));
      this._remoteTicks.add(m.tick);
    }

    _readyFor(t) { return this._remoteTicks.has(t) || this._lastRemoteTick >= t; }

    advance(dtSeconds) {
      if (!this.inMatch) return 1;
      this._acc += Math.min(dtSeconds, 0.25);
      let steps = 0;
      while (steps < MAX_STEPS_PER_FRAME) {
        const next = this.tick + 1;
        if (!this._readyFor(next)) {              // lockstep 等待远端该 tick 输入（可为空声明）
          if (this.stallSince === null) this.stallSince = Date.now();
          if (!this._stallFired && Date.now() - this.stallSince > STALL_TIMEOUT_MS) {
            this._stallFired = true; this._onEvent({ kind: 'opponent_gone' });
          }
          return steps;
        }
        if (this._acc < TICK) break;
        this._acc -= TICK; steps++;
        const merged = this.enterTick();
        void merged;
      }
      if (this.stallSince !== null && this._readyFor(this.tick + 1)) this.stallSince = null;
      return steps;
    }

    _testFastForwardStall(sec) {
      if (this.stallSince !== null && !this._stallFired) {
        this.stallSince -= sec * 1000;
        this.advance(0);
      }
    }

    enterTick() {
      const t = ++this.tick;
      this._lastRemoteTick = Math.max(this._lastRemoteTick, t - 1);
      const cmds = [...(this._local.get(t) || []), ...(this._remote.get(t) || [])]
        .sort((a, b) => a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : a.seq - b.seq);
      this._local.delete(t); this._remote.delete(t);
      return { commands: cmds.map(({ playerId, seq, ...c }) => c), tick: t };
    }

    submitHash(tick, hash) {
      this._hashes.set(tick, hash);
      this._send({ type: 'state_hash', tick, hash });
      const rh = this._remoteHashes.get(tick);
      if (rh !== undefined) this._checkHash(tick, hash, rh);
    }
    feedRemoteHash(m) { this._remoteHashes.set(m.tick, m.hash); }
    _checkHash(tick, mine, theirs) {
      if (mine === theirs || this.desynced) return;
      this.desynced = true; this._onEvent({ kind: 'desync', tick });
    }

    endMatch(results) { this._send({ type: 'match_end', matchId: this._matchId || 'm', results }); this.inMatch = false; }
  }

  root.TKNet = { NetSession };
})(typeof window !== 'undefined' ? window : globalThis);
```

（实现时允许微调内部结构使测试全绿，但公共接口不得偏离本任务 Interfaces。）

- [x] **Step 4: 跑测试确认通过并提交**

Run: `node --test tests/unit/netsession.test.mjs` → PASS
```bash
git add net/client.js tests/unit/netsession.test.mjs
git commit -m "feat(net): lockstep session with stall, desync, lobby api"
```

---

### Task 6: 桥接注入工具 + 桥接桩 v1（联机战斗初始化）

**Files:**
- Create: `tools/inject-bridge.mjs`
- Create: `net/bridge.js`
- Modify: `takeover.js`（仅由工具注入）
- Test: `tests/unit/inject-bridge.test.mjs`、`tests/e2e/bridge-init.mjs`、`tests/e2e/regression-singleplayer.mjs`、`tests/e2e/run-all.mjs`（E2E 汇总运行器，顺带创建）

**Interfaces:**
- Consumes: `$hxClasses`（takeover.js IIFE 闭包内）、`GameApp.instance()`、`data_LevelInfo`、`level_SupplyBuildingType`
- Produces: `window.TakeoverNet = { active, matchConfig, level, battleScr, applyingRemote, activate(cfg), applyCommand(cmd), finishMission(win), hooks, test }`；`activate({levelId, team, seed, startInMs})` 倒计时后调用 `GameApp.instance().CreateBattleScr(levelId)`；`hooks.onCommand(cmd)`（Task 7 桥接捕获时回调，供 session 接线）、`hooks.onMissionOver(win)`、`hooks.onBattleReady(level)`；`test.{startBattle(company0Level), nodeOwners(), playerRaceIdx()}`（仅探测用）。

- [x] **Step 1: 写注入工具的失败测试**

`tests/unit/inject-bridge.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import { injectBridge, BRIDGE_MARKER } from '../../tools/inject-bridge.mjs';
import { promises as fs } from 'node:fs';
import os from 'node:os'; import path from 'node:path';

async function tmpCopy() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tk-'));
  const dst = path.join(dir, 'takeover.js');
  await fs.writeFile(dst, 'var x=1;\nApplicationMain.main();\n})(typeof exports != "undefined" ? exports : window);\n');
  return { dir, dst };
}

test('injects bridge after ApplicationMain.main() with marker; idempotent', async () => {
  const { dst } = await tmpCopy();
  await injectBridge(dst);
  let src = await fs.readFile(dst, 'utf8');
  assert.ok(src.includes(BRIDGE_MARKER));
  assert.ok(src.indexOf('ApplicationMain.main();') < src.indexOf(BRIDGE_MARKER));
  assert.ok(src.includes('window.TakeoverNet'));
  const len1 = src.length;
  await injectBridge(dst);                        // 二次注入幂等
  src = await fs.readFile(dst, 'utf8');
  assert.equal(src.length, len1);
  assert.equal(src.split(BRIDGE_MARKER).length - 1, 1);
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `node --test tests/unit/inject-bridge.test.mjs` → FAIL（工具不存在）

- [x] **Step 3: 实现 tools/inject-bridge.mjs**

```js
import { promises as fs } from 'node:fs';
export const BRIDGE_MARKER = '/*__TAKEOVER_NET_BRIDGE__*/';
const ANCHOR = 'ApplicationMain.main();';

export async function injectBridge(takeoverPath, bridgePath = new URL('../../net/bridge.js', import.meta.url).pathname) {
  let src = await fs.readFile(takeoverPath, 'utf8');
  if (src.includes(BRIDGE_MARKER)) return false;
  const bridge = await fs.readFile(bridgePath, 'utf8');
  const at = src.indexOf(ANCHOR);
  if (at < 0) throw new Error('anchor ApplicationMain.main() not found');
  const insertAt = at + ANCHOR.length;
  const wrapped = `\n${BRIDGE_MARKER}\n;(function(){ try {\n${bridge}\n} catch (e) { console.warn('[TakeoverNet] bridge disabled:', e); } })();\n`;
  src = src.slice(0, insertAt) + wrapped + src.slice(insertAt);
  await fs.writeFile(takeoverPath, src);
  return true;
}

if (process.argv[1] === import.meta.filename) injectBridge(process.argv[2] || 'takeover.js').then(ok => console.log(ok ? 'bridge injected' : 'already injected'));
```

- [x] **Step 4: 跑测试确认通过**

Run: `node --test tests/unit/inject-bridge.test.mjs` → PASS

- [x] **Step 5: 验证联机关卡清单（敌方=1 的 company 0 关卡）**

Run: `node -e "
const src = require('fs').readFileSync('takeover.js','utf8');
const s = src.indexOf('createEnemyPlayers: function');
const seg = src.slice(s, s + 9000);
const m = seg.match(/case 0:[\s\S]*?break;\s*case 1:/);
const block = m[0];
for (let lvl = 0; lvl < 10; lvl++) {
  const lm = block.match(new RegExp('case ' + lvl + ':([\\\\s\\\\S]*?)(?=case ' + (lvl+1) + ':|$)'));
  console.log('level', lvl, '-> enemies:', lm ? (lm[1].match(/enemyPlayers\.push/g) || []).length : '?');
}"`
Expected: 输出每关敌方数量。把 `敌方数 === 1` 的关卡号固化到 Task 9 的 `LEVELS` 常量（当前判断至少 0/1/2 满足；若更多则一并加入）。

- [x] **Step 6: 写 net/bridge.js v1 并注入**

`net/bridge.js`（此文件在 takeover.js 的 IIFE 作用域内执行，可直接引用 `$hxClasses`）：

```js
// TakeoverNet bridge — runs inside takeover.js IIFE, $hxClasses in scope.
var HX = $hxClasses;
var TK = window.TakeoverNet = {
  active: false, matchConfig: null, level: null, battleScr: null, applyingRemote: false,
  hooks: { onCommand: null, onMissionOver: null, onBattleReady: null },
  test: {},
};

TK.activate = function (cfg) {           // cfg: {levelId, team, seed, startInMs}
  TK.matchConfig = cfg; TK.active = true;
  setTimeout(function () {
    try { HX.GameApp.instance().CreateBattleScr(cfg.levelId); }
    catch (e) { console.error('[TakeoverNet] deep start failed', e); TK.active = false; }
  }, cfg.startInMs || 3000);
};

// ---- patch 1: battle init (race mirror + lockAI + tutorial skip) ----
var BattleScrProto = (function(){
  // 类名探测：takeover.js 中为 var ui_BattleScr，注册名可能是 "ui.BattleScr" 或裸名
  var cand = ['ui.BattleScr','ui_BattleScr'];
  for (var i=0;i<cand.length;i++) if (HX[cand[i]]) return HX[cand[i]].prototype;
  return null;
})();
if (!BattleScrProto) throw new Error('ui_BattleScr prototype not found');

var origInitBattleBlock = BattleScrProto.initBattleBlock;
BattleScrProto.initBattleBlock = function () {
  var self = this;
  if (!TK.active) { return origInitBattleBlock.call(this); }
  // 联机模式：复制原逻辑但交换 player/enemyPlayers（team 1 侧），并跳过战役进度耦合
  var batDef = new (HX.GameBattleDef)();
  batDef.resManager = this.m_def.resManager;
  batDef.mouseDeveice = this.m_def.mouseDev;
  batDef.keyboardDevice = this.m_def.keyboardDev;
  var lvlInf = HX['data.LevelInfo'].create(this.m_def.profile.selectedCompany().info().id(), this.m_levelNum);
  batDef.levelNum = this.m_levelNum;
  batDef.levelUID = lvlInf.getLevelUID();
  var localPlayer = this.m_def.profile.selectedCompany().createPlayer(lvlInf);
  var enemies = lvlInf.createEnemyPlayers();
  if (TK.matchConfig.team === 1) {           // 镜像：客机扮演关卡敌方
    batDef.player = enemies[0];
    batDef.enemyPlayers = [localPlayer];
  } else {
    batDef.player = localPlayer;
    batDef.enemyPlayers = [enemies[0]];
  }
  batDef.refHintLayer = new (HX['hud.item.HintLayer'])();
  // 注意：原实现把 hintLayer 加进 ui_BattleScr.game_panel_c_；沿用：
  if (window.__tkGamePanelHook) window.__tkGamePanelHook(batDef.refHintLayer);
  this.m_gameBattle = new (HX.GameBattle)(batDef);
  this.m_gameBattle.signalUpdatedLevelStatistic().connect(function(){});
  this.m_gameBattle.signalMissionOver().connect(function (stat) { TK._onMissionOver(stat); });
  // ui_BattleScr.battle_c_.addChildAt —— 通过原型静态字段访问：
  var hostCtor = BattleScrProto.constructor;
  // battle_c_/game_panel_c_ 是静态显示容器，探测赋值见 _tkAttach
  TK._pendingBattle = { scr: this, batDef: batDef };
  TK._attachVisuals();
  this.tutorial_wnd_ = null;                  // 联机不开教程
};
TK._attachVisuals = function () {
  var p = TK._pendingBattle; if (!p) return;
  try {
    // 静态容器：源码为 ui_BattleScr.battle_c_ / game_panel_c_（闭包变量 ui_BattleScr 可直接用）
    if (typeof ui_BattleScr !== 'undefined' && ui_BattleScr.battle_c_) {
      ui_BattleScr.battle_c_.addChildAt(p.scr.m_gameBattle.image(), 0);
    }
    TK.level = p.scr.m_gameBattle.m_level;
    TK.battleScr = p.scr;
    TK.level.lockAI = true;                    // 关停敌方脚本 AI（教程同款机制）
    TK._pendingBattle = null;
    if (TK.hooks.onBattleReady) TK.hooks.onBattleReady(TK.level);
  } catch (e) { console.error('[TakeoverNet] attach failed', e); }
};
TK._onMissionOver = function (stat) {
  if (!TK.active || !TK.level) return;
  var win = TK.level.getMissionStat().missionOverStatus === HX['battle.stat.MissionStats'].MISSION_COMPLETE;
  if (TK.hooks.onMissionOver) TK.hooks.onMissionOver(win);
  TK.active = false;                          // 结束后退出联机态（Task 10 完善回大厅）
};
// 联机时跳过教程
var origSkip = HX.GameBattle.SkipTutorial;
HX.GameBattle.SkipTutorial = function (uid) { return TK.active ? true : origSkip(uid); };
// 联机时 onMissionOver 不写战役进度
var origOnMissionOver = BattleScrProto.onMissionOver;
BattleScrProto.onMissionOver = function (stat) {
  if (TK.active) return;                      // 由 TK._onMissionOver 走联机结算
  return origOnMissionOver.call(this, stat);
};
// 探测 API（E2E 用）
TK.test.nodeOwners = function () {
  var out = [], it = TK.level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) { var kn = it.next(); out.push({ owner: kn.owner && kn.owner.toString(), hp: kn.getHP() }); }
  return out;
};
TK.test.playerRaceIdx = function () { return TK.level.player().getRace()._hx_index; };
```

注入：`node tools/inject-bridge.mjs takeover.js`

**实现者注意**：`initBattleBlock` 原实现第 112608-112630 行是权威参照——凡本桩与原实现分歧（如 `signalUpdatedLevelStatistic` 的 `$bind`、静态容器名），以能在浏览器跑通为准修正桩，不改原函数。`battle_c_`/`game_panel_c_` 若非静态可达，改为在 `ui_BattleScr` 构造后从实例侧（`this.m_image` 子容器）挂接，并在 E2E 中验证战斗画面真实渲染（canvas 像素非全黑 + `TK.level` 非空）。

- [x] **Step 7: 写 E2E（bridge-init）失败测试**

`tests/e2e/bridge-init.mjs`：

```js
import { startServer } from '../../server/server.js';
import { chromium } from 'playwright';
import assert from 'node:assert';

const root = new URL('../..', import.meta.url).pathname;
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.addInitScript(() => { window.__TK_E2E__ = true; });
await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.TakeoverNet && window.TakeoverNet.test, null, { timeout: 20000 });

// team 0 视角直进战斗（跳过倒计时）
await page.evaluate(() => window.TakeoverNet.activate({ levelId: 0, team: 0, seed: 42, startInMs: 100 }));
await page.waitForFunction(() => window.TakeoverNet.level && window.TakeoverNet.level.lockAI === true, null, { timeout: 30000 });
const probe = await page.evaluate(() => ({
  race: window.TakeoverNet.test.playerRaceIdx(),
  owners: window.TakeoverNet.test.nodeOwners(),
  battleActive: !!window.TakeoverNet.battleScr,
}));
assert.ok(probe.battleActive);
assert.ok(probe.owners.length >= 2, 'key nodes exist');
console.log('team0 playerRaceIdx=', probe.race, 'nodes=', probe.owners.length);
await page.screenshot({ path: '/tmp/bridge-team0.png' });
assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
await browser.close(); srv.close();
console.log('PASS bridge-init');
```

`tests/e2e/run-all.mjs`：

```js
import { spawnSync } from 'node:child_process';
const tests = ['bridge-init', 'regression-singleplayer'];
for (const t of tests) {
  const r = spawnSync('node', [`tests/e2e/${t}.mjs`], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`E2E FAILED: ${t}`); process.exit(1); }
}
console.log('E2E ALL PASS');
```

- [x] **Step 8: 跑 E2E 确认失败→修正桥接→通过**

Run: `node tests/e2e/bridge-init.mjs`
Expected 首跑: FAIL（timeouts/attach 错误）→ 按"实现者注意"修 net/bridge.js → 重注入 → PASS。
镜像验证（追加在同文件末尾、`PASS bridge-init` 之前）：开第二个 page 用 `team:1` 同样激活，断言 `team1.playerRaceIdx() === team0EnemyRace`（enemy race 取法：`page0.evaluate(() => window.TakeoverNet.level.m_def.enemyPlayers[0].getRace()._hx_index)`）。

- [x] **Step 9: 单机回归 E2E**

`tests/e2e/regression-singleplayer.mjs`：

```js
import { startServer } from '../../server/server.js';
import { chromium } from 'playwright';
import assert from 'node:assert';

const root = new URL('../..', import.meta.url).pathname;
const srv = await startServer({ rootDir: root, port: 0 });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.goto(`http://localhost:${srv.port}/index.html`, { waitUntil: 'load' });
await page.waitForFunction(() => window.TakeoverNet, null, { timeout: 20000 });
// 不激活联机 → 桥接静默：等待标题屏出现（游戏主循环运转的标志 = level 未被创建、无报错）
await page.waitForTimeout(12000);
const state = await page.evaluate(() => ({
  active: window.TakeoverNet.active, level: !!window.TakeoverNet.level,
  gameAlive: !!window.lime || document.querySelectorAll('canvas').length > 0,
}));
assert.equal(state.active, false);
assert.equal(state.level, false);
assert.ok(state.gameAlive, 'game canvas alive');
assert.equal(errors.length, 0, `page errors: ${errors.join('; ')}`);
await browser.close(); srv.close();
console.log('PASS regression-singleplayer');
```

Run: `node tests/e2e/regression-singleplayer.mjs` → PASS

- [x] **Step 10: 提交**

```bash
git add tools/inject-bridge.mjs net/bridge.js takeover.js tests/
git commit -m "feat(net): injected bridge v1 - net battle init, race mirror, lockAI"
```

---

### Task 7: 指令捕获与注入（net/commands.js + 桥接 v2）

**Files:**
- Create: `net/commands.js`
- Modify: `net/bridge.js`（追加指令包装与 applyCommand）
- Modify: `takeover.js`（重新注入）
- Test: `tests/unit/commands.test.mjs`、`tests/e2e/command-inject.mjs`

**Interfaces:**
- Consumes: `window.TakeoverNet`（Task 6）、`TK.session` 约定：`net/lobby.js`（Task 9）负责把 `NetSession` 实例挂到 `window.TakeoverNet.session`
- Produces: `TKCmd.encode*(...)` 与 `TKCmd.apply(level, cmd, side)`：
  - `TKCmd.localSide(level) = level.player()`、`TKCmd.remoteSide(level) = level.m_def.enemyPlayers[0]`
  - `apply(level, {k:'buy', unit:'GUARDS_T1_W', node:'n1'}, 'remote')` → `level.buyUnit(battle_ArmyStat[unit], resolveNode(level,'n1'))`
  - `k:'build'` → `level.buildSupplyBuilding(node, type)`（type=0/1/2 → `level_SupplyBuildingType` 枚举数组）
  - `k:'spell'` → `new battle_spell_SpellData(battle_spell_SpellData.getSpellInfo(id), side.bonuses)` + `position.x/y` 赋值 + `level.castSpell(sd, side)`
  - `k:'ult'` → `level.castUltimateSpell(side)`
  - `k:'atk'` → `level.sendToAttackFrom(node, node._defenders[0])`（defenders 空则忽略）
  - `resolveNode(level, nodeId)` → `level.getNodes().h[nodeId] || level.getNodes().getReserved(nodeId)`（描述→keyNode：`level.getKeyNodes().getObject(node.description)`）
  - `nodeIdOf(node)`（keyNode→字符串 id）：初始化时遍历 `getNodes()` 建 description→id 映射（节点 id 来自关卡解析器 `_marker` 名）

- [x] **Step 1: 写单元失败测试（映射与编码纯逻辑，Node 可跑）**

`tests/unit/commands.test.mjs`：

```js
import { test } from 'node:test';
import assert from 'node:assert';
import '../../net/commands.js';

const fakeLevel = {
  _nodeMap: { n1: { description: 'd1' }, n2: { description: 'd2' } },
  getNodes() { const self = this; return { h: this._nodeMap, getReserved: k => self._nodeMap[k] }; },
  getKeyNodes() { const kn = { d1: { description: 'd1', owner: 'x' } }; return { getObject: d => kn[d] }; },
  player() { return { name: 'local' }; },
  m_def: { enemyPlayers: [{ name: 'remote' }] },
  bought: [], built: [], spells: [], ults: [], atks: [],
  buyUnit(a, n) { this.bought.push([a, n]); },
  buildSupplyBuilding(n, t) { this.built.push([n, t]); },
  castSpell(sd, c) { this.spells.push([sd, c]); },
  castUltimateSpell(c) { this.ults.push(c); },
  sendToAttackFrom(n, s) { this.atks.push([n, s]); },
};
globalThis.battle_ArmyStat = { GUARDS_T1_W: { tag: 'G' } };
globalThis.battle_spell_SpellData = class { constructor(info, bonus) { this.info = info; this.position = { x: 0, y: 0 }; } };
globalThis.battle_spell_SpellData.getSpellInfo = id => ({ id });
globalThis.level_SupplyBuildingType = { Village: 0, Graveyard: 1, Mine: 2 };

test('TKCmd applies buy/build/spell/ult/atk to remote side', () => {
  TKCmd.apply(fakeLevel, { k: 'buy', unit: 'GUARDS_T1_W', node: 'n1' }, 'remote');
  assert.equal(fakeLevel.bought[0][0].tag, 'G');
  TKCmd.apply(fakeLevel, { k: 'build', node: 'n1', type: 1 }, 'remote');
  assert.equal(fakeLevel.built[0][1], 1);
  TKCmd.apply(fakeLevel, { k: 'spell', id: 3, x: 11, y: 22 }, 'remote');
  assert.equal(fakeLevel.spells[0][0].info.id, 3);
  assert.equal(fakeLevel.spells[0][0].position.x, 11);
  assert.equal(fakeLevel.spells[0][1].name, 'remote');
  TKCmd.apply(fakeLevel, { k: 'ult' }, 'local');
  assert.equal(fakeLevel.ults[0].name, 'local');
  const kn = { description: 'd1', _defenders: [{ id: 'sq1' }] };
  fakeLevel.getKeyNodes = () => ({ getObject: () => kn });
  TKCmd.apply(fakeLevel, { k: 'atk', node: 'n1' }, 'remote');
  assert.equal(fakeLevel.atks[0][1].id, 'sq1');
});

test('unknown node / missing defenders are no-ops, not throws', () => {
  TKCmd.apply(fakeLevel, { k: 'buy', unit: 'GUARDS_T1_W', node: 'nope' }, 'remote');
  TKCmd.apply(fakeLevel, { k: 'atk', node: 'n1' }, 'remote');   // defenders 空对象版见 fake
  assert.ok(true);
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `node --test tests/unit/commands.test.mjs` → FAIL

- [x] **Step 3: 实现 net/commands.js**

```js
(function (root) {
  function sideOf(level, side) { return side === 'remote' ? level.m_def.enemyPlayers[0] : level.player(); }
  function resolveNode(level, nodeId) {
    const nodes = level.getNodes();
    return nodes.h[nodeId] || (nodes.getReserved ? nodes.getReserved(nodeId) : null);
  }
  function resolveKeyNode(level, nodeId) {
    const node = resolveNode(level, nodeId);
    return node ? level.getKeyNodes().getObject(node.description) : null;
  }
  function apply(level, cmd, side) {
    try {
      if (cmd.k === 'buy') {
        const stat = root.battle_ArmyStat && root.battle_ArmyStat[cmd.unit];
        const kn = resolveKeyNode(level, cmd.node);
        if (stat && kn) level.buyUnit(stat, kn);
      } else if (cmd.k === 'build') {
        const kn = resolveKeyNode(level, cmd.node);
        if (kn) level.buildSupplyBuilding(kn, cmd.type);
      } else if (cmd.k === 'spell') {
        const info = root.battle_spell_SpellData.getSpellInfo(cmd.id);
        const sd = new root.battle_spell_SpellData(info, sideOf(level, side).bonuses);
        sd.position.x = cmd.x; sd.position.y = cmd.y;
        level.castSpell(sd, sideOf(level, side));
      } else if (cmd.k === 'ult') {
        level.castUltimateSpell(sideOf(level, side));
      } else if (cmd.k === 'atk') {
        const kn = resolveKeyNode(level, cmd.node);
        if (kn && kn._defenders && kn._defenders[0]) level.sendToAttackFrom(kn, kn._defenders[0]);
      }
    } catch (e) { console.warn('[TKCmd] apply failed', cmd, e); }
  }
  root.TKCmd = { apply, resolveNode, resolveKeyNode, sideOf };
})(typeof window !== 'undefined' ? window : globalThis);
```

（浏览器中 `battle_ArmyStat` 等在 takeover.js IIFE 内——桥接 v2 把它们引用进 `window.__TK_GAME = { ArmyStat: battle_ArmyStat, SpellData: battle_spell_SpellData, MissionStats: battle_stat_MissionStats }`，`net/commands.js` 优先取 `root.__TK_GAME`。实现时统一：`const G = root.__TK_GAME || root;` 后用 `G.battle_ArmyStat`。）

- [x] **Step 4: 跑测试确认通过**

Run: `node --test tests/unit/commands.test.mjs` → PASS

- [x] **Step 5: 桥接 v2 —— 捕获包装（追加到 net/bridge.js 末尾）**

```js
// ---- patch 2: command capture / injection ----
window.__TK_GAME = { ArmyStat: battle_ArmyStat, SpellData: battle_spell_SpellData };
TK._nodeIds = null;
TK._buildNodeIdMap = function () {           // description -> id（初始化时调用一次）
  TK._nodeIds = new Map();
  var nodes = TK.level.getNodes(), h = nodes.h || {};
  for (var k in h) TK._nodeIds.set(h[k].description, k);
};
TK.nodeIdOfKeyNode = function (kn) { return TK._nodeIds ? TK._nodeIds.get(kn.description) : null; };

var wrapTargets = [
  { proto: HX['level.LevelVisual'].prototype, name: 'buyUnit', enc: function (args) {
      return args[1] ? { k: 'buy', unit: TK._armyName(args[0]), node: TK._nodeIdOfKn(args[1]) } : null; } },
  { proto: HX['level.LevelVisual'].prototype, name: 'buildSupplyBuilding', enc: function (args) {
      return args[0] ? { k: 'build', node: TK._nodeIdOfKn(args[0]), type: args[1] } : null; } },
  { proto: HX['level.LevelVisual'].prototype, name: 'castSpell', enc: function (args) {
      var sd = args[0]; return sd ? { k: 'spell', id: sd.id, x: sd.position.x, y: sd.position.y } : null; } },
  { proto: HX['level.LevelVisual'].prototype, name: 'castUltimateSpell', enc: function () { return { k: 'ult' }; } },
  { proto: HX['level.LevelVisual'].prototype, name: 'sendToAttackFrom', enc: function (args) {
      return args[0] && args[1] ? { k: 'atk', node: TK._nodeIdOfKn(args[0]) } : null; } },
];
TK._armyName = function (stat) {
  var G = window.__TK_GAME.ArmyStat;
  for (var k in G) if (G[k] === stat) return k;
  return null;
};
TK._nodeIdOfKn = function (knOrNode) {
  if (!TK._nodeIds) return null;
  var id = TK._nodeIds.get(knOrNode.description);
  return id;
};
TK._wireCapture = function () {              // battleReady 后调用
  TK._buildNodeIdMap();
  wrapTargets.forEach(function (t) {
    var orig = t.proto[t.name];
    t.proto[t.name] = function () {
      var args = Array.prototype.slice.call(arguments);
      var cmd = TK.applyingRemote || !TK.active ? null : t.enc(args);
      var isLocalAction = cmd && TK._touchesLocalSide(t.name, args);
      var r = orig.apply(this, args);
      if (isLocalAction && TK.hooks.onCommand) TK.hooks.onCommand(cmd);
      return r;
    };
  });
};
TK._touchesLocalSide = function (name, args) {
  try {
    if (name === 'castSpell' || name === 'castUltimateSpell') {
      var c = args[1] !== undefined ? args[1] : args[0];
      return c === TK.level.player();
    }
    if (name === 'buyUnit') return true;      // 买兵经节点 owner 计费；本地 UI 只能操作本地节点
    return true;
  } catch (e) { return false; }
};
TK.applyCommand = function (cmd) {
  if (!TK.level || !TK.active) return;
  TK.applyingRemote = true;
  try { window.TKCmd.apply(TK.level, cmd, 'remote'); }
  finally { TK.applyingRemote = false; }
};
```

（在 Task 6 的 `TK._attachVisuals` 成功路径末尾追加 `TK._wireCapture();`。捕获语义：**先执行后上报**——本地立即生效，远端到 tick 时重放；`buyUnit` 捕获需过滤远端注入引发的调用（`applyingRemote` 已挡）。）

重新注入：`node tools/inject-bridge.mjs takeover.js`（先 `git checkout takeover.js` 恢复未注入态再注入，保持幂等）。

- [x] **Step 6: 写 E2E 注入测试**

`tests/e2e/command-inject.mjs`：复用 Task 6 的启动样板；激活 `team:0` 等 `onBattleReady`；然后：

```js
await page.evaluate(() => {
  const level = window.TakeoverNet.level;
  const nodes = [];
  const it = level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) nodes.push(it.next());
  window.__myNodes = nodes.filter(kn => kn.owner === level.m_def.player.description).length;
});
const before = await page.evaluate(() => window.TakeoverNet.level.getSquadsIterator().hasNext());
// 远端注入：在本地玩家节点买一队兵（充当“敌方在我视角的操作”验证管线）
const myNode = await page.evaluate(() => {
  const level = window.TakeoverNet.level;
  const ids = [];
  const it = level.getNodes().getStorageIterator ? level.getNodes().getStorageIterator() : null;
  const h = level.getNodes().h;
  for (const k in h) ids.push(k);
  return ids;
});
await page.evaluate(() => window.TakeoverNet.applyCommand({ k: 'buy', unit: 'GUARDS_T1_W', node: window.__myNodeId }));
```

（实现时先把 `__myNodeId` 定为“属于 player 的第一个 keyNode 的节点 id"——在 evaluate 里遍历 `getKeyNodes()`，用 `TK._nodeIds` 反查。）断言：5 秒内 `level.getSquadsIterator()` 出现新 squad（数量增加），且 `TakeoverNet.hooks.onCommand` 未被远端注入触发（`applyingRemote` 生效）。截图 `/tmp/command-inject.png`。

Run: `node tests/e2e/command-inject.mjs` → 修至 PASS（`tests/e2e/run-all.mjs` 的 tests 数组加入 `'command-inject'`）。

- [x] **Step 7: 提交**

```bash
git add net/commands.js net/bridge.js takeover.js tests/
git commit -m "feat(net): command capture wrappers and remote injection"
```

---

### Task 8: 定步长驱动 + seed PRNG + desync 哈希（桥接 v3）

**Files:**
- Modify: `net/bridge.js`（tick 驱动、PRNG、哈希采集）
- Modify: `takeover.js`（重新注入）
- Test: `tests/e2e/lockstep-determinism.mjs`、单元补充 `tests/unit/netsession.test.mjs`（哈希不匹配已覆盖）

**Interfaces:**
- Consumes: `TKNet.NetSession`（Task 5）、`TKHash`/`TKRng`（Task 4）、`TKCmd`（Task 7）
- Produces: `TK.session`（当前 NetSession，由 Task 9 lobby 建立）；桥接行为：联机时 `processScreen` 以 0.05s 定步长推进；`Math.random` 对局期间被替换；`TK.stateHash()`；`TK.desyncBanner(bool)`（显示/隐藏 DOM 横幅）。

- [x] **Step 1: 桥接 v3 追加（net/bridge.js 末尾）**

```js
// ---- patch 3: fixed-tick driving + seeded rng + state hash ----
var TICK = 0.05, HASH_EVERY = 40;
TK._origRandom = Math.random;
TK._hashCount = 0;
TK.stateHash = function () {
  var parts = [], it = TK.level.getKeyNodes().getStorageIterator();
  while (it.hasNext()) { var kn = it.next(); parts.push(kn.getHP() + ':' + (kn.owner ? kn.owner.toString() : '?')); }
  var sq = 0, sit = TK.level.getSquadsIterator();
  while (sit.hasNext()) { sq++; sit.next(); }
  var p = TK.level.player(), e = TK.level.m_def.enemyPlayers[0];
  parts.push('sq' + sq, 'g' + Math.round(p.getGold()), 'm' + Math.round(p.getMana()),
             'G' + Math.round(e.getGold()), 'M' + Math.round(e.getMana()));
  return window.TKHash.fnv1a32(parts.join('|'));
};
TK._origProcessScreen = BattleScrProto.processScreen;
BattleScrProto.processScreen = function (time_step) {
  var s = TK.session;
  if (!TK.active || !s || !s.inMatch) return TK._origProcessScreen.call(this, time_step);
  var steps = s.advance(time_step);
  if (steps === 0) { TK._stallNotice(true); return; }       // 冻结：等待对手指令
  TK._stallNotice(false);
  for (var i = 0; i < steps; i++) {
    var merged = s.enterTick();
    merged.commands.forEach(function (c) { TK.applyCommand(c); });
    TK._origProcessScreen.call(this, TICK);
    if (s.tick % HASH_EVERY === 0) {
      var h = TK.stateHash();
      s.submitHash(s.tick, h);
    }
  }
};
TK._stallShown = false;
TK._stallNotice = function (on) {
  if (on === TK._stallShown) return;
  TK._stallShown = on;
  var el = document.getElementById('tk-stall');
  if (!el) { el = document.createElement('div'); el.id = 'tk-stall';
    el.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#c62828;color:#fff;padding:6px 14px;border-radius:4px;z-index:99999;display:none;font-family:sans-serif';
    el.textContent = '等待对手…（网络延迟）'; document.body.appendChild(el); }
  el.style.display = on ? 'block' : 'none';
};
TK.desyncBanner = function (on) {
  var el = document.getElementById('tk-desync');
  if (!el) { el = document.createElement('div'); el.id = 'tk-desync';
    el.style.cssText = 'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);background:#e65100;color:#fff;padding:6px 14px;border-radius:4px;z-index:99999;display:none;font-family:sans-serif';
    el.textContent = '⚠ 状态不同步（desync）已检测，结果可能不一致'; document.body.appendChild(el); }
  el.style.display = on ? 'block' : 'none';
};
// battleReady 时启用 seed PRNG；对局结束恢复
TK._enableRng = function () { if (TK.session) Math.random = TK.session.random.bind(TK.session); };
TK._disableRng = function () { Math.random = TK._origRandom; };
```

（在 `TK._attachVisuals` 成功路径加 `TK._enableRng();`；在 `TK._onMissionOver` 与对局清理路径加 `TK._disableRng();`。）

- [x] **Step 2: 重新注入 + 单元回归**

```bash
git checkout takeover.js && node tools/inject-bridge.mjs takeover.js
npm test    # 全部仍 PASS
```

- [x] **Step 3: 写双页确定性 E2E**

`tests/e2e/lockstep-determinism.mjs`：两个 browser context 页面 A/B，各加载游戏；各自创建**同一个**本地假 session（不经真实网络，直接 `new TKNet.NetSession({send(){}, onEvent(){}})` + `beginMatch({seed:77, myTeam:0/1})`，挂 `TK.session`）；A 在 tick 5/15/25 通过 `session.enqueueCommand`（feedRemoteInput 到 B，B feedRemoteInput 到 A，双向桥接假网络）注入 `buy` 指令；运行 20 秒后断言：

```js
const ha = await pageA.evaluate(() => window.TakeoverNet.stateHash());
const hb = await pageB.evaluate(() => window.TakeoverNet.stateHash());
assert.equal(ha, hb, 'state hashes diverged');
assert.equal(await pageA.evaluate(() => window.TakeoverNet.session.desynced), false);
```

（假网络桥：Node 侧保存 `pageA.evaluate` 的入站函数引用——两页各暴露 `window.__feed(str)` 调用对方 `session.feed`，由测试脚本搬运消息。）

Run: `node tests/e2e/lockstep-determinism.mjs` → 若哈希不一致：用 `TK.stateHashVerbose()`（临时导出 parts 数组）定位首个分歧子系统（节点 HP/小队数/资源），常见修复=确认两页 `Math.random` 都已被 seed PRNG 替换、`processScreen` 包装未被绕过。修至 PASS；加入 run-all。

- [x] **Step 4: 提交**

```bash
git add net/bridge.js takeover.js tests/e2e/lockstep-determinism.mjs tests/e2e/run-all.mjs
git commit -m "feat(net): fixed-tick lockstep driving, seeded rng, desync hash"
```

---

### Task 9: 大厅 UI 与全流程接线（net/lobby.js + index.html）

**Files:**
- Create: `net/lobby.js`
- Create: `net/lobby.css`
- Modify: `index.html`（`</body>` 前加 `<link rel="stylesheet" href="net/lobby.css">` 与三个 `<script src="net/proto.js|client.js|commands.js|lobby.js">`，置于 takeover.js 之后）
- Test: `tests/e2e/lobby-full-flow.mjs`

**Interfaces:**
- Consumes: `TKNet.NetSession`、`TakeoverNet`（activate/hooks）、Task 6 Step 5 固化的 `LEVELS`
- Produces: 大厅 UI：右下角“联机对战”按钮 → 面板（昵称、建房显示房间码、加入输入框、房主关卡下拉、双方 Ready、聊天、状态行、opponent_left/desync 弹窗）；`match_start` → `TakeoverNet.activate({levelId, team, seed, startInMs})`；`TK.session` 挂接与 `TakeoverNet.hooks`：`onCommand → session.enqueueCommand`；`onBattleReady` 无操作；`onEvent desync → TK.desyncBanner(true)`；`opponent_gone/opponent_left → 弹窗+复位大厅`；`onMissionOver(win) → session.endMatch + 结算弹窗`。

- [x] **Step 1: LEVELS 常量**

Task 6 Step 5 的输出固化（示例，以实测为准）：`const LEVELS = [{id:0,name:'帝国再临'},{id:1,name:'复仇'},{id:2,name:'进军大陆'}];`

- [x] **Step 2: 实现 net/lobby.js**

```js
(function () {
  const LEVELS = [{ id: 0, name: '帝国再临' }, { id: 1, name: '复仇' }, { id: 2, name: '进军大陆' }];
  const TK = window.TakeoverNet;
  const session = new TKNet.NetSession({
    send: m => ws && ws.readyState === 1 && ws.send(TKProto.encode(m)),
    onEvent: handleEvent,
  });
  let ws = null, myName = '玩家' + Math.floor(Math.random() * 900 + 100);

  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onmessage = e => session.feed(e.data);
    ws.onclose = () => { if (session.inMatch) { alert('网络断开，对局结束'); location.reload(); } };
    return new Promise(r => ws.onopen = r);
  }

  // ---- UI 构建（面板 DOM 略式展示，实现按此结构）----
  // <div id=tk-lobby><button id=tk-open>联机对战</button>
  //   <div id=tk-panel> 昵称input | 建房btn | 加入input+btn | 房间码span
  //     关卡select(LEVELS) | 玩家列表ul | 准备btn | 聊天log+input | 状态span </div></div>
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'net/lobby.css';
  function buildUI() { /* 按上述结构 createElement 并绑定事件：
    open.onclick = openPanel; create.onclick = ()=>{connect().then(()=>session.join(myName,null))};
    join.onclick = ()=>{connect().then(()=>session.join(myName, joinInput.value.trim().toUpperCase()))};
    levelSel.onchange = ()=>session.setLevel(+levelSel.value);
    readyBtn.onclick = ()=>session.setReady(true);
    chatSend.onclick = ()=>{session.chat(chatInput.value); chatInput.value=''}; */ }

  function handleEvent(e) {
    if (e.kind === 'error') status(e.message);
    if (e.kind === 'lobby_update') renderPlayers(e.players), roomCode.textContent = e.lobbyId;
    if (e.kind === 'level_changed') levelSel.value = String(e.levelId);
    if (e.kind === 'chat') appendChat(`${e.displayName}: ${e.text}`);
    if (e.kind === 'match_start') {
      TK.session = session;
      TK.hooks.onCommand = c => session.enqueueCommand(c);
      TK.hooks.onMissionOver = win => { session.endMatch({ players: [{ playerId: 'me', score: win ? 1 : 0, win }] });
        showResult(win); };
      TK.activate({ levelId: e.levelId, team: e.players.find(p => p.playerId === session.myId)?.team ?? 0,
        seed: e.seed, startInMs: e.startInMs });
    }
    if (e.kind === 'desync') TK.desyncBanner(true);
    if (e.kind === 'opponent_left' || e.kind === 'opponent_gone') { alert('对手已离开/断线'); cleanupToLobby(); }
    if (e.kind === 'match_end') showResult(e.results.players[0].win);
  }
  window.addEventListener('load', buildUI);
})();
```

`net/lobby.css`：深色面板、右下角固定、z-index 9999、按钮/列表基础样式（20 行内）。

- [x] **Step 3: index.html 修改**

`</body>` 之前：

```html
<link rel="stylesheet" href="net/lobby.css">
<script src="net/proto.js"></script>
<script src="net/rng.js"></script>
<script src="net/hash.js"></script>
<script src="net/client.js"></script>
<script src="net/commands.js"></script>
<script src="net/lobby.js"></script>
```

- [x] **Step 4: 全流程 E2E**

`tests/e2e/lobby-full-flow.mjs`：真实服务器 + 两个 context：
1. A 页点“联机对战”→输入昵称→建房 → 断言房间码显示；
2. B 页加入该码 → 双方玩家列表 2 人；
3. A 选 levelId 2 → B 页下拉同步；
4. 双方点 Ready → 3.5 秒后两页都满足 `TakeoverNet.level && TakeoverNet.level.lockAI === true`；
5. 镜像断言：`A.level.player().getRace()._hx_index !== B.level.player().getRace()._hx_index`，且 A 的 player === B 的 `enemyPlayers[0]` 种族；
6. A 页 `session.enqueueCommand({k:'ult'})` → B 页 1 秒内收到 `input` 事件（`session._remote` 出现该 tick）；
7. 对话框/弹窗无 pageerror。
加入 run-all，跑通提交：

```bash
git add net/lobby.js net/lobby.css index.html tests/e2e/lobby-full-flow.mjs tests/e2e/run-all.mjs
git commit -m "feat(net): lobby ui wired to bridge, full join/ready/start flow"
```

---

### Task 10: 全链路对战 E2E + 回归 + README + 交付

**Files:**
- Create: `tests/e2e/pvp-match.mjs`
- Modify: `README.md`
- Test: 全部现有测试

**Interfaces:**
- Consumes: 全部前序
- Produces: `TakeoverNet.test.finish(win)`（E2E 强制结算钩子：调 `TK._onMissionOver` 内部路径）；交付分支合并。

- [x] **Step 1: 结算测试钩子（net/bridge.js 追加）**

```js
TK.test.finish = function (win) {
  if (!TK.level) return;
  // 直接驱动与真实胜负一致的内部状态：把一方节点 HP 归零触发 checkMissionOver 路径过于侵入；
  // E2E 采用与 onMissionOver 相同的读取口径：
  TK._onMissionOverForce(win);
};
TK._onMissionOverForce = function (win) {
  if (TK.hooks.onMissionOver) TK.hooks.onMissionOver(win);
  TK.active = false; TK._disableRng();
};
```

（`match_end` 的 `results` 由 lobby 的 `onMissionOver` 上报，A/B 各自上报自身胜负。）

- [x] **Step 2: 全链路 E2E**

`tests/e2e/pvp-match.mjs`：真实服务器 + 两页完整大厅流程（同 Task 9）；进战斗后脚本化对战 60 秒：每 3 秒随机一侧 `enqueueCommand`（从该侧 `TK._nodeIds` 中属于 player 的节点随机 `buy`；指令合法性不足金/兵时游戏自然忽略——不断言购买成功，只断言同步性）；期间断言：
- 每隔 10 秒 `stateHash()` 两页相等（直接比较，双保险）；
- `session.desynced === false`；
- 无 pageerror。
60 秒后 `A.evaluate(() => TakeoverNet.test.finish(true))`、`B.evaluate(() => TakeoverNet.test.finish(false))` → 断言两页均收到 `match_end`（`session` 的 `onEvent` 记录），结果互补；desync 横幅未出现。加入 run-all。

- [x] **Step 3: 全量回归**

```bash
node tools/inject-bridge.mjs takeover.js   # 确认已注入（幂等）
npm test && npm run test:e2e
```
Expected: 单元全 PASS；E2E（bridge-init、regression-singleplayer、command-inject、lockstep-determinism、lobby-full-flow、pvp-match）全 PASS。

- [x] **Step 4: README 补充联机说明**

`README.md` 追加：

```markdown
## 联机对战（PvP）
1. `npm install && npm start`（默认 http://localhost:8080）
2. 两个浏览器标签页/局域网设备打开该地址
3. 右下角“联机对战”→ 一方建房并把 4 位房间码给另一方加入
4. 房主选关卡 → 双方准备 → 自动开局（联机可选关卡：company 0 单敌方关卡）
5. 对战规则与单机相同；断线=对局结束；检测到不同步会显示橙色横幅

架构：`server/`（Node 房间中转）+ `net/`（客户端协议/会话/大厅/桥接）+ takeover.js 尾部注入的桥接桩（`tools/inject-bridge.mjs` 生成）。
```

- [x] **Step 5: 合并交付**

```bash
git add README.md net/bridge.js tests/e2e/pvp-match.mjs tests/e2e/run-all.mjs
git commit -m "feat(net): full pvp e2e, finish hooks, docs"
git checkout main && git merge --no-ff feature/multiplayer -m "merge: multiplayer PvP mode (lockstep over websocket)"
npm test && npm run test:e2e   # main 上最终验证
```

---

## 计划自审记录

- **Spec 覆盖**：spec §3 组件 → Task 1-5/9；§4 协议 → Task 3/4；§5 生命周期 → Task 6/9；§6 同步模型 → Task 5/8；§7 桥接 → Task 6/7/8；§8 错误处理 → Task 3/5/9；§10 测试 → 各任务 + Task 10；§11 git → 各任务提交 + Task 10 合并。无缺口。
- **占位符扫描**：Task 9 lobby.js 的 UI 构建函数体以结构注释给出（DOM 模板明确、事件绑定明确），属可执行描述而非 TBD；其余任务均为完整代码。
- **类型一致性**：`NetSession.enqueueCommand/advance/enterTick/submitHash`、`TKCmd.apply(level,cmd,side)`、`TakeoverNet.activate/applyCommand/stateHash/session` 在各任务间引用一致；`playerId` 排序规则统一为字典序。
- **Review Focus**：6 条全部钉到 owning task 的测试（见节首）。
