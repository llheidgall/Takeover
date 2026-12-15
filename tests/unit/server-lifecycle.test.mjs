import { test } from 'node:test';
import assert from 'node:assert';
import WebSocket from 'ws';
import { startServer } from '../../server/server.js';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

function dial(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
const wait = ms => new Promise(r => setTimeout(r, ms));
function collect(ws) {
  const msgs = [];
  ws.on('message', d => msgs.push(JSON.parse(d.toString())));
  return msgs;
}
// wait for a message of `type` that arrives AFTER `since` (index), matching `pred`
async function nextMsg(msgs, type, pred = () => true, timeout = 3000, since = 0) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const hit = msgs.slice(since).find(m => m.type === type && pred(m));
    if (hit) return hit;
    await wait(15);
  }
  throw new Error(`timeout waiting ${type}; got ${JSON.stringify(msgs.map(m => m.type))}`);
}

test('MATCH_END puts the room back to waiting so a rematch can start', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port);
  const m1 = collect(ws1), m2 = collect(ws2);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2' }));
  await nextMsg(m1, 'PLAYER_JOINED');
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  ws2.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  const s1 = await nextMsg(m1, 'GAME_START');

  const mark1 = m1.length;
  ws1.send(JSON.stringify({ type: 'MATCH_END', clientId: 'c1', result: 'win' }));
  const lobby = await nextMsg(m1, 'LOBBY', m => m.state === 'waiting', 3000, mark1);
  assert.equal(lobby.state, 'waiting', 'room must leave the playing state');
  assert.ok(lobby.players.every(p => !p.ready), 'ready flags must be cleared');
  // the peer's own result report still reaches the other page after the reset
  await nextMsg(m2, 'MATCH_END', m => m.clientId === 'c1');

  // both pages click ready again -> a fresh match starts with a new seed
  const mark2 = m1.length;
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  ws2.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  const s2 = await nextMsg(m1, 'GAME_START', () => true, 3000, mark2);
  assert.notEqual(s2.seed, s1.seed, 'rematch must not reuse the finished match seed');

  ws1.close(); ws2.close();
  srv.close();
});

test('a player leaving before start refreshes the roster for the survivor', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port);
  const m1 = collect(ws1);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'ROOM' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2', roomCode: 'ROOM' }));
  await nextMsg(m1, 'LOBBY', m => m.players.length === 2);

  const mark = m1.length;
  ws2.terminate();
  const after = await nextMsg(m1, 'LOBBY', m => m.players.length === 1, 3000, mark);
  assert.deepEqual(after.players.map(p => p.clientId), ['c1']);
  assert.equal(after.state, 'waiting');

  ws1.close();
  srv.close();
});

test('a non-ready leaver does not eat a ready slot (match still starts)', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port), ws3 = await dial(srv.port);
  const m1 = collect(ws1);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'SLOT' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2', roomCode: 'SLOT' }));
  await nextMsg(m1, 'LOBBY', m => m.players.length === 2);

  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  await nextMsg(m1, 'LOBBY', m => m.players.some(p => p.clientId === 'c1' && p.ready));

  ws2.terminate();                                    // leaves without ever readying
  await nextMsg(m1, 'LOBBY', m => m.players.length === 1, 3000, 0);

  ws3.send(JSON.stringify({ type: 'JOIN', clientId: 'c3', roomCode: 'SLOT' }));
  const mark = m1.length;
  ws3.send(JSON.stringify({ type: 'READY', clientId: 'c3', mode: 'pvp' }));
  const start = await nextMsg(m1, 'GAME_START', () => true, 3000, mark);
  assert.deepEqual(start.clients.slice().sort(), ['c1', 'c3']);

  ws1.close(); ws3.close();
  srv.close();
});

test('a mid-match disconnect releases the survivor back to waiting', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port);
  const m1 = collect(ws1);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1', roomCode: 'DROP' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2', roomCode: 'DROP' }));
  await nextMsg(m1, 'LOBBY', m => m.players.length === 2);
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  ws2.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  await nextMsg(m1, 'GAME_START');

  const mark = m1.length;
  ws2.terminate();
  await nextMsg(m1, 'PLAYER_LEFT', m => m.clientId === 'c2', 3000, mark);
  const lobby = await nextMsg(m1, 'LOBBY', m => m.state === 'waiting', 3000, mark);
  assert.equal(lobby.players.length, 1);

  ws1.close();
  srv.close();
});

test('keepalive sweep does not evict a healthy connection', async () => {
  const srv = await startServer({ rootDir: root, port: 0, pingIntervalMs: 20 });
  const ws = await dial(srv.port);
  const msgs = collect(ws);
  ws.send(JSON.stringify({ type: 'JOIN', clientId: 'alive' }));
  await nextMsg(msgs, 'PLAYER_JOINED');
  await wait(150);
  assert.equal(ws.readyState, WebSocket.OPEN, 'an answering client must survive several sweeps');
  ws.close();
  srv.close();
});
