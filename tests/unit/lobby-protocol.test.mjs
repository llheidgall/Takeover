import { test } from 'node:test';
import assert from 'node:assert';
import WebSocket from 'ws';
import { validateMessage, createRoom, handleMessage } from '../../server/protocol.js';
import { startServer } from '../../server/server.js';
import { fileURLToPath } from 'node:url';

// ---------- protocol-level (pure logic) ----------

function room2() {
  const room = createRoom('r1', 'pvp', 'AB2Z');
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, () => {});
  handleMessage(room, { type: 'JOIN', clientId: 'c2' }, () => {});
  return room;
}

test('validateMessage accepts new lobby message types', () => {
  assert.doesNotThrow(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 2 }));
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1' }), /levelId/);
  assert.doesNotThrow(() => validateMessage({ type: 'HASH', clientId: 'c1', frame: 40, hash: 'ab12' }));
  assert.throws(() => validateMessage({ type: 'HASH', clientId: 'c1', frame: 40 }), /hash/);
  assert.doesNotThrow(() => validateMessage({ type: 'CHAT', clientId: 'c1', text: 'hi' }));
  assert.throws(() => validateMessage({ type: 'CHAT', clientId: 'c1', text: '' }), /text/);
  assert.doesNotThrow(() => validateMessage({ type: 'JOIN', clientId: 'c1', roomCode: 'AB2Z' }));
  assert.doesNotThrow(() => validateMessage({ type: 'MATCH_END', clientId: 'c1', result: 'win' }));
  assert.throws(() => validateMessage({ type: 'MATCH_END', clientId: 'c1', result: 'nope' }), /result/);
  assert.throws(() => validateMessage({ type: 'MATCH_END', clientId: 'c1' }), /result/);
});

test('MATCH_END is relayed once both sides reported or immediately', () => {
  const room = room2();
  room.started = true;
  const out = [];
  handleMessage(room, { type: 'MATCH_END', clientId: 'c1', result: 'win' }, m => out.push(m));
  assert.deepEqual(out, [{ type: 'MATCH_END', clientId: 'c1', result: 'win' }]);
});

test('createRoom stores code and default level', () => {
  const room = createRoom('r1', 'pvp', 'AB2Z');
  assert.equal(room.code, 'AB2Z');
  assert.equal(room.levelId, 0);
  const auto = createRoom('r2', 'pvp');
  assert.equal(auto.code, null);
});

test('host LEVEL sets room level and broadcasts LEVEL_SET; guest cannot', () => {
  const room = room2();
  const out = [];
  handleMessage(room, { type: 'LEVEL', clientId: 'c1', levelId: 2 }, m => out.push(m));
  assert.equal(room.levelId, 2);
  assert.deepEqual(out, [{ type: 'LEVEL_SET', levelId: 2, hostSide: 0, scenario: undefined, mapDef: undefined, seats: undefined }]);
  out.length = 0;
  handleMessage(room, { type: 'LEVEL', clientId: 'c2', levelId: 5 }, m => out.push(m));
  assert.equal(room.levelId, 2);       // unchanged
  assert.equal(out.length, 0);
});

test('GAME_START carries levelId and startInMs', () => {
  const room = room2();
  room.levelId = 3;
  const out = [];
  handleMessage(room, { type: 'READY', clientId: 'c1', mode: 'pvp' }, () => {});
  handleMessage(room, { type: 'READY', clientId: 'c2', mode: 'pvp' }, m => out.push(m));
  const start = out.at(-1);
  assert.equal(start.type, 'GAME_START');
  assert.equal(start.levelId, 3);
  assert.equal(start.startInMs, 3000);
});

test('HASH is relayed to the room like TICK', () => {
  const room = room2();
  room.started = true;
  const out = [];
  handleMessage(room, { type: 'HASH', clientId: 'c1', frame: 40, hash: 'ab12' }, m => out.push(m));
  assert.deepEqual(out, [{ type: 'HASH', clientId: 'c1', frame: 40, hash: 'ab12' }]);
});

test('CHAT is relayed with sender id and is capped to 200 chars', () => {
  const room = room2();
  const out = [];
  handleMessage(room, { type: 'CHAT', clientId: 'c1', text: 'x'.repeat(300) }, m => out.push(m));
  assert.equal(out[0].type, 'CHAT');
  assert.equal(out[0].clientId, 'c1');
  assert.equal(out[0].text.length, 200);
});

// ---------- server-level (websocket flow with room codes) ----------

const root = fileURLToPath(new URL('../..', import.meta.url));

function dial(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    const msgs = [];
    ws.on('message', d => msgs.push(JSON.parse(d.toString())));
    ws.on('open', () => resolve({ ws, msgs }));
    ws.on('error', reject);
  });
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function nextMsg(sock, type, timeout = 2000) {
  const start = Date.now();
  while (!sock.msgs.some(m => m.type === type)) {
    if (Date.now() - start > timeout) throw new Error(`timeout waiting ${type}; got ${JSON.stringify(sock.msgs)}`);
    await wait(20);
  }
  return sock.msgs.find(m => m.type === type);
}
async function latest(sock, type, timeout = 2000) {
  const start = Date.now();
  while (true) {
    const found = sock.msgs.filter(m => m.type === type).pop();
    if (found) return found;
    if (Date.now() - start > timeout) throw new Error(`timeout waiting ${type}; got ${JSON.stringify(sock.msgs)}`);
    await wait(20);
  }
}

test('room code flow: create, join, full error, lobby broadcast, ready -> start', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const a = await dial(srv.port), b = await dial(srv.port), c = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'AB2Z' }));
  await nextMsg(a, 'PLAYER_JOINED');
  const lobbyA = await latest(a, 'LOBBY');
  assert.equal(lobbyA.code, 'AB2Z');
  assert.equal(lobbyA.players.length, 1);

  b.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c2', roomCode: 'ab2z' }));   // case-insensitive
  await nextMsg(b, 'PLAYER_JOINED');
  const lobbyB = await latest(b, 'LOBBY');
  assert.equal(lobbyB.players.length, 2);
  assert.deepEqual(lobbyB.players.map(p => p.clientId), ['c1', 'c2']);

  // rooms now hold up to 4 players; c3/c4 join, a 5th is refused
  c.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c3', roomCode: 'AB2Z' }));
  await nextMsg(c, 'PLAYER_JOINED');
  const lobbyC = await latest(c, 'LOBBY');
  assert.equal(lobbyC.players.length, 3);

  const d = await dial(srv.port);
  d.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c4', roomCode: 'AB2Z' }));
  await nextMsg(d, 'PLAYER_JOINED');
  const e = await dial(srv.port);
  e.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c5', roomCode: 'AB2Z' }));
  const err = await nextMsg(e, 'ERROR');
  assert.match(err.message, /ROOM_FULL/);

  a.ws.send(JSON.stringify({ type: 'LEVEL', clientId: 'c1', levelId: 2 }));
  assert.equal((await nextMsg(b, 'LEVEL_SET')).levelId, 2);

  // start requires every connected player ready
  for (const w of [a, b, c]) await w.ws; // no-op keeps ordering readable
  a.ws.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  b.ws.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  await wait(50);
  let early = null;
  try { early = await latest(a, 'GAME_START'); } catch (e) { }
  assert.equal(early || null, null, 'no start until ALL players ready');
  c.ws.send(JSON.stringify({ type: 'READY', clientId: 'c3', mode: 'pvp' }));
  d.ws.send(JSON.stringify({ type: 'READY', clientId: 'c4', mode: 'pvp' }));
  const starts = await Promise.all([a, b, c, d].map(w => nextMsg(w, 'GAME_START')));
  assert.equal(starts[0].levelId, 2);
  assert.deepEqual(starts.map(s => s.seed), [starts[0].seed, starts[0].seed, starts[0].seed, starts[0].seed]);
  assert.equal(starts[0].startInMs, 3000);
  assert.deepEqual(starts[0].clients, ['c1', 'c2', 'c3', 'c4']);

  a.ws.send(JSON.stringify({ type: 'HASH', clientId: 'c1', frame: 40, hash: 'ff00' }));
  const h = await nextMsg(b, 'HASH');
  assert.equal(h.hash, 'ff00');

  for (const w of [a, b, c, d, e]) w.ws.close();
  await wait(50);
  srv.close();
});

test('GAME_START carries the creator companyId; late joiner cannot override', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const a = await dial(srv.port), b = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'CMP1', companyId: 7 }));
  await nextMsg(a, 'PLAYER_JOINED');
  b.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c2', roomCode: 'CMP1', companyId: 99 }));
  await nextMsg(b, 'PLAYER_JOINED');
  a.ws.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  b.ws.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  const s1 = await nextMsg(a, 'GAME_START'), s2 = await nextMsg(b, 'GAME_START');
  assert.equal(s1.companyId, 7, 'host companyId wins');
  assert.equal(s2.companyId, 7);
  a.ws.close(); b.ws.close();
  await wait(50);
  srv.close();
});

test('joining a started room by code yields ALREADY_PLAYING error', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const a = await dial(srv.port), b = await dial(srv.port), c = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'STRT' }));
  b.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c2', roomCode: 'STRT' }));
  await nextMsg(a, 'PLAYER_JOINED');
  await nextMsg(b, 'PLAYER_JOINED');
  a.ws.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  b.ws.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  await nextMsg(a, 'GAME_START');
  c.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c3', roomCode: 'STRT' }));
  const err = await nextMsg(c, 'ERROR');
  assert.match(err.message, /ALREADY_PLAYING/);
  a.ws.close(); b.ws.close(); c.ws.close();
  await wait(50);
  srv.close();
});

test('unknown room code creates the room (join_lobby creates when absent)', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const a = await dial(srv.port);
  a.ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'NEW1' }));
  await nextMsg(a, 'PLAYER_JOINED');
  const lobby = await latest(a, 'LOBBY');
  assert.equal(lobby.code, 'NEW1');
  a.ws.close();
  await wait(50);
  srv.close();
});
