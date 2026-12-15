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
async function nextMsg(msgs, type, timeout = 2000) {
  const start = Date.now();
  while (!msgs.some(m => m.type === type)) {
    if (Date.now() - start > timeout) throw new Error(`timeout waiting ${type}; got ${JSON.stringify(msgs)}`);
    await wait(20);
  }
  return msgs.find(m => m.type === type);
}

test('server starts and accepts connections', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  assert.ok(srv.port > 0);
  const ws = await dial(srv.port);
  ws.close();
  srv.close();
});

test('server routes JOIN to auto-match room', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port);
  const msgs1 = collect(ws1);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  const joined = await nextMsg(msgs1, 'PLAYER_JOINED');
  assert.equal(joined.clientId, 'c1');
  assert.equal(joined.playerCount, 1);
  ws1.close();
  srv.close();
});

test('two clients ready together trigger GAME_START with same seed', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port);
  const msgs1 = collect(ws1), msgs2 = collect(ws2);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2' }));
  await nextMsg(msgs1, 'PLAYER_JOINED');
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  ws2.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  const s1 = await nextMsg(msgs1, 'GAME_START'), s2 = await nextMsg(msgs2, 'GAME_START');
  assert.equal(s1.seed, s2.seed);
  assert.deepEqual(s1.clients.slice().sort(), ['c1', 'c2']);
  ws1.close(); ws2.close();
  srv.close();
});

test('tick batching relays merged actions at matching frames', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port);
  const msgs1 = collect(ws1), msgs2 = collect(ws2);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2' }));
  await nextMsg(msgs1, 'PLAYER_JOINED');
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  ws2.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  await nextMsg(msgs1, 'GAME_START');
  ws1.send(JSON.stringify({ type: 'TICK', clientId: 'c1', frame: 0, actions: [{ type: 'move', x: 5 }] }));
  ws2.send(JSON.stringify({ type: 'TICK', clientId: 'c2', frame: 0, actions: [] }));
  const batch1 = await nextMsg(msgs1, 'TICK_BATCH'), batch2 = await nextMsg(msgs2, 'TICK_BATCH');
  assert.equal(batch1.frame, 0);
  assert.deepEqual(batch1.actions, { c1: [{ type: 'move', x: 5 }], c2: [] });
  assert.deepEqual(batch1, batch2);
  ws1.close(); ws2.close();
  srv.close();
});

test('malformed messages get ERROR, unknown types rejected, connection survives', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port);
  const msgs1 = collect(ws1);
  ws1.send('not json');
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  await nextMsg(msgs1, 'PLAYER_JOINED');
  ws1.send(JSON.stringify({ type: 'WAT', clientId: 'c1' }));
  const err = await nextMsg(msgs1, 'ERROR');
  assert.match(err.message, /type|clientId/i);
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  await wait(100);
  assert.equal(ws1.readyState, WebSocket.OPEN);
  ws1.close();
  srv.close();
});

test('opponent disconnect during play broadcasts PLAYER_LEFT', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws1 = await dial(srv.port), ws2 = await dial(srv.port);
  const msgs1 = collect(ws1), msgs2 = collect(ws2);
  ws1.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  ws2.send(JSON.stringify({ type: 'JOIN', clientId: 'c2' }));
  await nextMsg(msgs1, 'PLAYER_JOINED');
  ws1.send(JSON.stringify({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  ws2.send(JSON.stringify({ type: 'READY', clientId: 'c2', mode: 'pvp' }));
  await nextMsg(msgs1, 'GAME_START');
  ws2.close();
  await nextMsg(msgs1, 'PLAYER_LEFT');
  ws1.close();
  srv.close();
});
