import { test } from 'node:test';
import assert from 'node:assert';
import { GameBridge } from '../../client/game-bridge.js';

function fakeClient() {
  const c = {
    connected: false,
    readySent: null,
    ticks: [],
    onMessage: null,
    connect() { this.connected = true; },
    sendReady(mode) { this.readySent = mode; },
    sendTick(frame, actions) { this.ticks.push({ frame, actions }); },
    disconnect() { this.connected = false; },
    // test helper: simulate server pushing a message
    receive(msg) { this.onMessage && this.onMessage(msg); },
  };
  return c;
}

test('init wires onMessage, connects, and ready delegates mode', () => {
  const fc = fakeClient();
  const bridge = new GameBridge(() => fc);
  bridge.init('ws://localhost:8080', 'pvp');
  assert.ok(fc.connected);
  assert.equal(typeof fc.onMessage, 'function');
  bridge.ready();
  assert.equal(fc.readySent, 'pvp');
});

test('GAME_START stores seed, resets frame, notifies state', () => {
  const fc = fakeClient();
  const bridge = new GameBridge(() => fc);
  bridge.init('ws://x', 'pvp');
  bridge.frame = 99; // stale frame from a previous match
  const events = [];
  bridge.onStateUpdate = e => events.push(e);
  fc.receive({ type: 'GAME_START', seed: 1234, clients: ['c1', 'c2'] });
  assert.equal(bridge.seed, 1234);
  assert.equal(bridge.frame, 0);
  assert.deepEqual(events, [{ type: 'GAME_START', seed: 1234, clients: ['c1', 'c2'] }]);
});

test('TICK_BATCH stores remote actions by frame', () => {
  const fc = fakeClient();
  const bridge = new GameBridge(() => fc);
  bridge.init('ws://x', 'pvp');
  fc.receive({ type: 'TICK_BATCH', frame: 7, actions: { c1: [{ type: 'move', x: 1 }], c2: [] } });
  assert.deepEqual(bridge.getRemoteActions(7), { c1: [{ type: 'move', x: 1 }], c2: [] });
  assert.deepEqual(bridge.getRemoteActions(8), {});
});

test('tick sends accumulated actions every frame, even when empty', () => {
  const fc = fakeClient();
  const bridge = new GameBridge(() => fc);
  bridge.init('ws://x', 'pvp');
  bridge.captureAction({ type: 'move', x: 10 });
  bridge.captureAction({ type: 'attack', target: 'e1' });
  bridge.tick();
  assert.deepEqual(fc.ticks[0], { frame: 0, actions: [{ type: 'move', x: 10 }, { type: 'attack', target: 'e1' }] });
  bridge.tick(); // no actions this frame — lockstep still requires a tick message
  assert.deepEqual(fc.ticks[1], { frame: 1, actions: [] });
  assert.equal(bridge.frame, 2);
  assert.equal(bridge.pendingActions.length, 0);
});

test('PLAYER_JOINED tracked; ERROR logged without throwing', () => {
  const fc = fakeClient();
  const bridge = new GameBridge(() => fc);
  bridge.init('ws://x', 'pvp');
  fc.receive({ type: 'PLAYER_JOINED', clientId: 'c2', playerCount: 2 });
  assert.equal(bridge.playerCount, 2);
  assert.doesNotThrow(() => fc.receive({ type: 'ERROR', message: 'boom' }));
});

test('disconnect delegates to client', () => {
  const fc = fakeClient();
  const bridge = new GameBridge(() => fc);
  bridge.init('ws://x', 'pvp');
  bridge.disconnect();
  assert.equal(fc.connected, false);
});
