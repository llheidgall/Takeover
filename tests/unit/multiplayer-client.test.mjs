import { test } from 'node:test';
import assert from 'node:assert';
import { MultiplayerClient } from '../../client/multiplayer-client.js';

test('MultiplayerClient connects and generates clientId', async () => {
  const mockWs = {
    readyState: 1,
    send: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const client = new MultiplayerClient('ws://localhost:8080', () => mockWs);
  assert.ok(client.clientId);
  assert.equal(client.clientId.length, 8);
});

test('MultiplayerClient sends JOIN on connect', async () => {
  const sent = [];
  let openHandler;
  const mockWs = {
    readyState: 1,
    send: (msg) => sent.push(JSON.parse(msg)),
    addEventListener: (event, cb) => {
      if (event === 'open') openHandler = cb;
    },
    removeEventListener: () => {},
  };

  const client = new MultiplayerClient('ws://localhost:8080', () => mockWs);
  client.connect();
  openHandler();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'JOIN');
  assert.equal(sent[0].clientId, client.clientId);
});

test('MultiplayerClient invokes onMessage callback', async () => {
  let listener;
  const mockWs = {
    readyState: 1,
    send: () => {},
    addEventListener: (event, cb) => {
      if (event === 'message') listener = cb;
    },
    removeEventListener: () => {},
  };

  const messages = [];
  const client = new MultiplayerClient('ws://localhost:8080', () => mockWs);
  client.onMessage = (msg) => messages.push(msg);
  client.connect();

  listener({ data: JSON.stringify({ type: 'TEST', payload: 'data' }) });

  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, 'TEST');
});

test('MultiplayerClient sendReady sends READY message', async () => {
  const sent = [];
  const mockWs = {
    readyState: 1,
    send: (msg) => sent.push(JSON.parse(msg)),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const client = new MultiplayerClient('ws://localhost:8080', () => mockWs);
  client.connect();
  client.sendReady('pvp');

  const ready = sent.find(m => m.type === 'READY');
  assert.ok(ready);
  assert.equal(ready.mode, 'pvp');
  assert.equal(ready.clientId, client.clientId);
});

test('MultiplayerClient sendTick sends TICK message', async () => {
  const sent = [];
  const mockWs = {
    readyState: 1,
    send: (msg) => sent.push(JSON.parse(msg)),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const client = new MultiplayerClient('ws://localhost:8080', () => mockWs);
  client.connect();
  client.sendTick(5, [{ type: 'move', x: 10 }]);

  const tick = sent.find(m => m.type === 'TICK');
  assert.ok(tick);
  assert.equal(tick.frame, 5);
  assert.deepEqual(tick.actions, [{ type: 'move', x: 10 }]);
});
