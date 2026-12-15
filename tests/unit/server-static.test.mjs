import { test } from 'node:test';
import assert from 'node:assert';
import { startServer } from '../../server/server.js';
import WebSocket from 'ws';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('serves index.html at / with correct mime', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const res = await fetch(`http://localhost:${srv.port}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /takeover\.js/);
  const res2 = await fetch(`http://localhost:${srv.port}/takeover.js`);
  assert.equal(res2.status, 200);
  assert.match(res2.headers.get('content-type'), /javascript/);
  srv.close();
});

test('websocket responds to JOIN on /ws', async () => {
  const srv = await startServer({ rootDir: root, port: 0 });
  const ws = new WebSocket(`ws://localhost:${srv.port}/ws`);
  await new Promise(r => ws.on('open', r));
  const reply = new Promise(r => ws.on('message', d => r(JSON.parse(d.toString()))));
  ws.send(JSON.stringify({ type: 'JOIN', clientId: 'c1' }));
  assert.deepEqual(await reply, { type: 'PLAYER_JOINED', clientId: 'c1', playerCount: 1 });
  ws.close();
  srv.close();
});
