import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { validateMessage, createRoom, handleMessage } from './protocol.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.ttf': 'font/ttf', '.woff': 'font/woff', '.dat': 'application/octet-stream',
  '.css': 'text/css',
};

export function startServer({ rootDir, port = 8080 }) {
  const rootAbs = path.resolve(rootDir);

  const httpServer = http.createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (urlPath === '/') urlPath = '/index.html';
      const filePath = path.join(rootAbs, urlPath);
      if (!filePath.startsWith(rootAbs)) { res.writeHead(403).end(); return; }
      const data = await fs.readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404).end('not found'); }
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const rooms = new Map();
  let roomCounter = 0;

  const broadcastLobby = (room) => {
    const payload = { type: 'LOBBY', code: room.code, state: room.started ? 'playing' : 'waiting',
      levelId: room.levelId,
      players: Array.from(room.clients.values()).map(c => ({ clientId: c.id, name: c.name || '', ready: !!c.ready })) };
    room.clients.forEach((_, cid) => {
      const target = Array.from(wss.clients).find(c => c.clientId === cid);
      if (target && target.readyState === 1) target.send(JSON.stringify(payload));
    });
  };

  wss.on('connection', (ws) => {
    let clientId = null;
    let roomId = null;

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }

      try {
        validateMessage(msg);

        if (msg.type === 'JOIN') {
          clientId = msg.clientId;
          let room = null;
          if (msg.roomCode) {
            const code = String(msg.roomCode).toUpperCase().slice(0, 4);
            room = Array.from(rooms.values()).find(r => r.code === code);
            if (room && room.started) { ws.send(JSON.stringify({ type: 'ERROR', message: 'ALREADY_PLAYING' })); return; }
            if (room && room.clients.size >= 2) { ws.send(JSON.stringify({ type: 'ERROR', message: 'ROOM_FULL' })); return; }
            if (!room) {
              roomId = `room-${roomCounter++}`;
              room = createRoom(roomId, 'pvp', code);
              rooms.set(roomId, room);
            } else {
              roomId = room.id;
            }
          } else {
            room = Array.from(rooms.values()).find(r => !r.started && r.clients.size < 2);
            if (!room) {
              roomId = `room-${roomCounter++}`;
              room = createRoom(roomId, 'pvp');
              rooms.set(roomId, room);
            } else {
              roomId = room.id;
            }
          }
          room.clients.set(clientId, { id: clientId, ready: false, name: String(msg.name || '').slice(0, 12) });
          ws.roomBroadcast = (payload) => {
            room.clients.forEach((_, cid) => {
              const target = Array.from(wss.clients).find(c => c.clientId === cid);
              if (target && target.readyState === 1) target.send(JSON.stringify(payload));
            });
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

        handleMessage(room, msg, ws.roomBroadcast);
        if (msg.type === 'READY') broadcastLobby(room);
      } catch (err) {
        ws.send(JSON.stringify({ type: 'ERROR', message: err.message }));
      }
    });

    ws.on('close', () => {
      if (roomId && rooms.has(roomId)) {
        const room = rooms.get(roomId);
        room.clients.delete(clientId);
        room.readyCount = Math.max(0, room.readyCount - 1);
        if (room.clients.size === 0) rooms.delete(roomId);
        else ws.roomBroadcast && ws.roomBroadcast({ type: 'PLAYER_LEFT', clientId });
      }
    });
  });

  return new Promise(resolve => httpServer.listen(port, () => resolve({
    httpServer, wss, port: httpServer.address().port,
    close: () => {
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
