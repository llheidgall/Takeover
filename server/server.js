import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createLogger } from './logfile.js';
import { validateMessage, createRoom, handleMessage, normalizeRoomSeats, resetRoom, startIfAllReady } from './protocol.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.ttf': 'font/ttf', '.woff': 'font/woff', '.dat': 'application/octet-stream',
  '.css': 'text/css',
};

export function startServer({ rootDir, port = 8080, pingIntervalMs = 20000 }) {
  const rootAbs = path.resolve(rootDir);

  const httpServer = http.createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (urlPath === '/') urlPath = '/index.html';
      const filePath = path.join(rootAbs, urlPath);
      if (!filePath.startsWith(rootAbs)) { res.writeHead(403).end(); return; }
      const data = await fs.readFile(filePath);
      res.writeHead(200, {
        'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-cache',   // stale cached takeover.js would run an old bridge
      });
      res.end(data);
    } catch { res.writeHead(404).end('not found'); }
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const rooms = new Map();
  let roomCounter = 0;

  const ts = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
  // 控制台照旧，同时落盘到 logs/server-<时间戳>.log，试玩后可用
  // tools/analyze-session-log.mjs 直接读问题（desync / 卡房 / 停摆）
  const fileLog = createLogger({ dir: path.join(rootAbs, 'logs') });
  const log = (...a) => {
    console.log(`[${ts()}]`, ...a);
    fileLog.log(...a);
  };

  // single fan-out path for a room: every message to the room goes through
  // here, so a leave/join mid-lobby can never leave one page with a stale roster
  const sendToRoom = (room, payload) => {
    const data = JSON.stringify(payload);
    room.clients.forEach((_, cid) => {
      const target = Array.from(wss.clients).find(c => c.clientId === cid);
      if (target && target.readyState === 1) target.send(data);
    });
  };

  const lobbyPayload = (room) => ({ type: 'LOBBY', code: room.code, state: room.started ? 'playing' : 'waiting',
    levelId: room.levelId, hostSide: room.hostSide, seats: room.seats || undefined, scenario: room.scenario || undefined, mapDef: room.mapDef || undefined, levels: room.levels || undefined,
    players: Array.from(room.clients.values()).map(c => ({ clientId: c.id, name: c.name || '', ready: !!c.ready })) });

  const broadcastLobby = (room) => sendToRoom(room, lobbyPayload(room));

  wss.on('connection', (ws) => {
    let clientId = null;
    let roomId = null;
    // half-open sockets (dropped wifi, laptop sleep) never fire 'close' on
    // their own; without this sweep the room keeps a ghost seat and every
    // lockstep frame waits forever for a tick that will never arrive
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    log('ws connect (total', wss.clients.size + ')');

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }

      try {
        validateMessage(msg);

        // client diagnostics land in the server console (not relayed)
        if (msg.type === 'LOG') {
          log(`[client ${msg.clientId}] ${msg.text}`);
          return;
        }

        if (msg.type === 'JOIN') {
          clientId = msg.clientId;
          let room = null;
          if (msg.roomCode) {
            const code = String(msg.roomCode).toUpperCase().slice(0, 4);
            room = Array.from(rooms.values()).find(r => r.code === code);
            if (room && room.started) { log(`JOIN ${clientId} code=${code} -> ALREADY_PLAYING`); ws.send(JSON.stringify({ type: 'ERROR', message: 'ALREADY_PLAYING' })); return; }
            if (room && room.clients.size >= 4) { log(`JOIN ${clientId} code=${code} -> ROOM_FULL`); ws.send(JSON.stringify({ type: 'ERROR', message: 'ROOM_FULL' })); return; }
            if (!room) {
              roomId = `room-${roomCounter++}`;
              room = createRoom(roomId, 'pvp', code);
              rooms.set(roomId, room);
              log(`room ${roomId} created by ${clientId} code=${code}`);
            } else {
              roomId = room.id;
            }
          } else {
            room = Array.from(rooms.values()).find(r => !r.started && r.clients.size < 4);
            if (!room) {
              roomId = `room-${roomCounter++}`;
              room = createRoom(roomId, 'pvp');
              rooms.set(roomId, room);
            } else {
              roomId = room.id;
            }
            log(`JOIN ${clientId} auto-match -> room ${roomId}`);
          }
          room.clients.set(clientId, { id: clientId, ready: false, name: String(msg.name || '').slice(0, 12) });
          if (msg.companyId != null && room.companyId == null) room.companyId = msg.companyId;   // creator's company wins
          if (msg.companyXp != null && room.companyXp == null) room.companyXp = msg.companyXp;
          if (Array.isArray(msg.levels) && msg.levels.length && room.levels == null) room.levels = msg.levels.slice(0, 30);
          if (room.seats) normalizeRoomSeats(room);   // the newcomer takes the next p-slot
          ws.roomBroadcast = (payload) => {
            if (payload.type !== 'TICK_BATCH' && payload.type !== 'HASH') {
              log(`room ${roomId} -> ${payload.type}`,
                payload.type === 'GAME_START' ? `seed=${payload.seed} level=${payload.levelId} hostSide=${payload.hostSide} clients=[${payload.clients}]` : '');
            }
            sendToRoom(room, payload);
          };
          ws.clientId = clientId;
          ws.send(JSON.stringify({ type: 'PLAYER_JOINED', clientId, playerCount: room.clients.size }));
          broadcastLobby(room);
          return;
        }

        const room = rooms.get(roomId);
        if (!room) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'not in room' }));
          return;
        }

        // 服务端顺手比哈希：两端（或 N 端）对同一帧给出不同摘要，就是真正的
        // 状态分叉。把首个分叉帧和各方摘要写进日志，试玩后不必靠猜。
        if (msg.type === 'HASH' && room.started) {
          if (!room.seenHashes) room.seenHashes = new Map();
          if (!room.seenHashes.has(msg.frame)) room.seenHashes.set(msg.frame, new Map());
          const frameHashes = room.seenHashes.get(msg.frame);
          frameHashes.set(msg.clientId, msg.hash);
          if (new Set(frameHashes.values()).size > 1 && !room.desyncLogged) {
            room.desyncLogged = true;
            log(`HASH MISMATCH room ${roomId} frame ${msg.frame}: ` +
              Array.from(frameHashes, ([cid, h]) => `${cid}=${h}`).join(' '));
          }
          if (room.seenHashes.size > 64) {
            const oldest = Math.min(...room.seenHashes.keys());
            room.seenHashes.delete(oldest);
          }
        }

        if (msg.type === 'READY') log(`room ${roomId} READY ${msg.clientId} (${room.clients.size} players, ${room.readyCount + 1} ready)`);
        handleMessage(room, msg, ws.roomBroadcast, () => broadcastLobby(room));
        if (msg.type === 'READY') broadcastLobby(room);
      } catch (err) {
        log('ERROR for message', msg && msg.type, err.message);
        ws.send(JSON.stringify({ type: 'ERROR', message: err.message }));
      }
    });

    ws.on('close', () => {
      log('ws close', clientId || '(unknown id)', roomId ? `room ${roomId}` : '');
      if (!roomId || !rooms.has(roomId)) return;
      const room = rooms.get(roomId);
      const departed = room.clients.get(clientId);
      room.clients.delete(clientId);
      // readyCount tracks the ready set, not the socket count: a non-ready
      // leaver used to decrement it, so the survivors' READY never completed
      // and the match silently never started
      if (departed && departed.ready) room.readyCount = Math.max(0, room.readyCount - 1);
      room.tickBuffer.clear();   // frames buffered for the departed client can never fill
      if (room.seats) normalizeRoomSeats(room);
      if (room.clients.size === 0) { rooms.delete(roomId); log(`room ${roomId} removed (empty)`); return; }
      sendToRoom(room, { type: 'PLAYER_LEFT', clientId });
      // a 1v1 that lost a player is over: back to waiting, so the survivor can
      // re-ready instead of sitting in a lockstep that will never advance
      if (room.started && room.clients.size < 2) {
        resetRoom(room);
        log(`room ${roomId} reset after player left mid-match`);
      } else if (!room.started) {
        // the survivor may now be the whole ready set — re-evaluate, otherwise
        // the lobby shows everyone ready while no GAME_START ever fires
        if (startIfAllReady(room, (p) => sendToRoom(room, p))) log(`room ${roomId} started after a leave`);
      }
      broadcastLobby(room);
    });
  });

  const keepalive = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) {
        log('ws keepalive timeout — terminating half-open socket', ws.clientId || '(pre-join)');
        ws.terminate();
        return;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch { }
    });
  }, pingIntervalMs);
  keepalive.unref && keepalive.unref();

  return new Promise(resolve => httpServer.listen(port, () => resolve({
    httpServer, wss, port: httpServer.address().port,
    close: () => {
      clearInterval(keepalive);
      fileLog.close();
      wss.clients.forEach(c => c.terminate());
      wss.close();
      httpServer.closeAllConnections && httpServer.closeAllConnections();
      httpServer.close();
    },
  })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  startServer({ rootDir: root }).then(s => console.log(`Takeover server: http://localhost:${s.port}`));
}
