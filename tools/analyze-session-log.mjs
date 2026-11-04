#!/usr/bin/env node
// 读联机会话日志 —— 把服务端落盘的日志（logs/server-*.log）读成一条时间线，
// 并自动指出"哪里不对"：卡住的房间、永远凑不齐的 ready、开不了局的匹配、
// 掉帧/停摆窗口、desync 与其首个分叉帧。
//
//   node tools/analyze-session-log.mjs logs/server-20261104-180000.log
//   node tools/analyze-session-log.mjs logs/*.log --room room-0
//   node tools/analyze-session-log.mjs logs/*.log --json
//
// 退出码：0 = 没发现异常；1 = 发现异常（可接进 CI 或试玩后自查）。
// 解析是宽松的：只认关键词，不依赖日志的精确格式，所以服务端以后加日志也不会炸。

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const json = args.includes('--json');
const roomFilter = (() => {
  const i = args.indexOf('--room');
  return i >= 0 ? args[i + 1] : null;
})();
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--room');
if (!files.length) {
  console.error('usage: node tools/analyze-session-log.mjs <logfile...> [--room room-0] [--json]');
  process.exit(2);
}

// `[18:08:44] ...` or `2026-11-04T18:08:44.123Z ...` or `[2026-11-04 18:08:44]`
const TS_RE = /^\s*(?:\[)?(\d{1,2}:\d{2}:\d{2})(?:\.\d+)?(?:\])?\s*(.*)$/;
const ISO_RE = /^\s*(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}:\d{2})(?:\.\d+)?Z?\s*(.*)$/;
const toSec = (hhmmss) => {
  const [h, m, s] = hhmmss.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

const events = [];
const anomalies = [];
const push = (ev) => { if (!roomFilter || !ev.room || ev.room === roomFilter) events.push(ev); };
const flag = (kind, detail) => anomalies.push({ kind, detail });

function parseFile(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    console.error(`cannot read ${file}: ${e.message}`);
    return;
  }
  const day = path.basename(file).match(/(\d{4})(\d{2})(\d{2})/);
  const dayLabel = day ? `${day[1]}-${day[2]}-${day[3]}` : '';
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let t = null, body = raw;
    let ts = null;
    let m = raw.match(ISO_RE);
    if (m) { t = toSec(m[2]); ts = m[2]; body = m[3]; }
    else {
      m = raw.match(TS_RE);
      if (m) { t = toSec(m[1]); ts = m[1]; body = m[2]; }
    }
    classify({ at: t, ts, body, file });
  }
}

const roomOf = (body) => (body.match(/room ((?!code)[\w-]+)/) || [])[1] || null;

function classify(ev) {
  const b = ev.body;
  const base = { at: ev.at, ts: ev.ts, file: path.basename(ev.file), body: b, room: roomOf(b) };
  // client-forwarded diagnostics: strip the prefix but keep classifying, so a
  // "[client x] heartbeat ... DESYNCED" line is still a desync, not noise
  if (/^\[client [^\]]+\]/.test(b)) {
    const inner = b.replace(/^\[client [^\]]+\]\s*/, '');
    if (/desync|DESYNC|mismatch|SIM FROZEN/i.test(inner)) return classify({ ...ev, body: inner });
    return push({ ...base, kind: 'client-log', room: roomOf(inner) });
  }

  if (/room \S+ created|auto-match -> room/.test(b)) return push({ ...base, kind: 'room-created' });
  if (/JOIN \S+ code=\S+ -> (ROOM_FULL|ALREADY_PLAYING)/.test(b)) {
    return push({ ...base, kind: 'join-rejected' });
  }
  if (/\bREADY\b/.test(b)) {
    const m = b.match(/READY (\S+) \((\d+) players, (\d+) ready\)/);
    return push({ ...base, kind: 'ready', player: m && m[1], players: m && +m[2], ready: m && +m[3] });
  }
  if (/GAME_START/.test(b)) {
    const seed = (b.match(/seed=(-?\d+)/) || [])[1];
    const level = (b.match(/level=(\d+)/) || [])[1];
    return push({ ...base, kind: 'game-start', seed, level });
  }
  if (/started after a leave/.test(b)) return push({ ...base, kind: 'start-after-leave' });
  if (/PLAYER_LEFT/.test(b)) return push({ ...base, kind: 'player-left' });
  if (/MATCH_END/.test(b)) return push({ ...base, kind: 'match-end' });
  if (/reset after player left|resetRoom|-> waiting/.test(b)) return push({ ...base, kind: 'room-reset' });
  if (/keepalive timeout|terminat/.test(b)) return push({ ...base, kind: 'keepalive-kill' });
  if (/DESYNC|desync/i.test(b)) {
    const frame = (b.match(/frame[=: ]+(\d+)/i) || [])[1];
    // the snapshot line is the *detail* of a desync already reported above it
    if (/SNAPSHOT/i.test(b)) return push({ ...base, kind: 'desync-snapshot', frame });
    return push({ ...base, kind: 'desync', frame });
  }
  if (/HASH/i.test(b) && /mismatch|differ|不一致/i.test(b)) {
    const frame = (b.match(/frame[=: ]+(\d+)/i) || [])[1];
    return push({ ...base, kind: 'hash-mismatch', frame });
  }
  if (/SIM FROZEN|stall|等待对手/i.test(b)) return push({ ...base, kind: 'stall' });
  if (/TICK_BATCH/.test(b)) return push({ ...base, kind: 'tick' });
  if (/LOBBY/.test(b)) return push({ ...base, kind: 'lobby' });
  push({ ...base, kind: 'other' });
}

for (const f of files) parseFile(f);

// ---------- 分析 ----------
events.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));

// 1) 开了局却停在 playing / 或全员 ready 但没开局
const byRoom = new Map();
for (const e of events) {
  if (!e.room) continue;
  if (!byRoom.has(e.room)) byRoom.set(e.room, []);
  byRoom.get(e.room).push(e);
}
for (const [room, list] of byRoom) {
  let started = false, matchEnds = 0, lastReady = null, lastLobbyPlaying = false;
  for (const e of list) {
    if (e.kind === 'ready') {
      lastReady = e;
      if (e.players && e.ready === e.players && e.players >= 2 && !started) {
        // 全员 ready 却没有紧随其后的 GAME_START
        const idx = list.indexOf(e);
        const next = list.slice(idx + 1, idx + 4).find(x => x.kind === 'game-start' || x.kind === 'ready');
        if (!next || next.kind !== 'game-start') {
          flag('ready-but-no-start', `${room} 在 ${e.body} 之后全员 ${e.ready}/${e.players} ready，但没有 GAME_START（房间卡住）`);
        }
      }
    }
    if (e.kind === 'game-start') started = true;
    if (e.kind === 'match-end') { matchEnds++; }
    if (e.kind === 'room-reset') started = false;
    if (e.kind === 'lobby') lastLobbyPlaying = /state=playing/.test(e.body);
    if (e.kind === 'join-rejected' && /ALREADY_PLAYING/.test(e.body)) {
      flag('ghost-playing-room', `${room}: ${e.body} —— 房间还在 playing，说明上一局没复位（rematch 会被拒）`);
    }
  }
  if (started && lastLobbyPlaying) {
    flag('stuck-playing', `${room} 最后一帧仍是 playing，没有回到 waiting（赛后无法再来一局）`);
  }
  if (started && matchEnds === 0) {
    flag('match-never-ended', `${room} 开局后没有 MATCH_END（对局可能中断或被踢）`);
  }
}

// 2) desync / hash 不一致：给出首个分叉帧与前后 3 条上下文
const desyncs = events.filter(e => e.kind === 'desync' || e.kind === 'hash-mismatch');
desyncs.forEach((d, i) => {
  const idx = events.indexOf(d);
  const ctx = events.slice(Math.max(0, idx - 3), idx + 1).map(e => `${e.ts || '?'} ${e.body}`).slice(-4);
  flag('desync', `第 ${i + 1} 次${d.kind === 'desync' ? ' desync' : ' 哈希不一致'}` +
    (d.frame ? `（frame ${d.frame}）` : '') + ` @${d.room || '?'}\n  上下文:\n    ` + ctx.join('\n    '));
});

// 3) tick 停摆：相邻 tick 时间差 > 3s 视为一次停摆
const ticks = events.filter(e => e.kind === 'tick' && e.at != null);
let stalls = 0;
for (let i = 1; i < ticks.length; i++) {
  const gap = ticks[i].at - ticks[i - 1].at;
  if (gap > 3) { stalls++; flag('tick-gap', `${gap}s 没有 tick（${ticks[i - 1].at}s → ${ticks[i].at}s），lockstep 停摆`); }
}

// 4) 半开连接清理
events.filter(e => e.kind === 'keepalive-kill').forEach(e =>
  flag('half-open', `${e.body} —— 有对端靠 ping 超时才被清掉，说明出现过幽灵席位`));

// ---------- 输出 ----------
const counts = events.reduce((acc, e) => (acc[e.kind] = (acc[e.kind] || 0) + 1, acc), {});
if (json) {
  console.log(JSON.stringify({ files, counts, anomalies, events }, null, 2));
} else {
  console.log(`\n=== 会话日志分析（${files.length} 个文件，${events.length} 条事件）===`);
  console.log('事件统计:', Object.entries(counts).map(([k, v]) => `${k}×${v}`).join('  '));
  for (const [room, list] of byRoom) {
    console.log(`\n-- ${room}: ${list.length} 条`);
    for (const e of list) {
      if (['tick', 'lobby'].includes(e.kind)) continue;
      console.log(`   ${(e.ts || '--:--:--').padEnd(8)}  ${e.kind.padEnd(17)} ${e.body.slice(0, 120)}`);
    }
  }
  console.log(`\n=== 结论 ===`);
  if (!anomalies.length) console.log('没有发现异常：房间生命周期完整，没有 desync/停摆记录。');
  else {
    console.log(`发现 ${anomalies.length} 处异常：`);
    anomalies.forEach((a, i) => console.log(`\n[${i + 1}] ${a.kind}\n  ${a.detail}`));
  }
  console.log('');
}
process.exit(anomalies.length ? 1 : 0);
