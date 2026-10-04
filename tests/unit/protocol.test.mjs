import { test } from 'node:test';
import assert from 'node:assert';
import { validateMessage, createRoom, handleMessage } from '../../server/protocol.js';

test('validateMessage rejects malformed', () => {
  assert.throws(() => validateMessage(null), /not an object/);
  assert.throws(() => validateMessage({}), /missing type/);
  assert.throws(() => validateMessage({ type: 123 }), /type not string/);
  assert.throws(() => validateMessage({ type: 'JOIN' }), /missing clientId/);
  assert.throws(() => validateMessage({ type: 'JOIN', clientId: '' }), /clientId empty/);
  assert.throws(() => validateMessage({ type: 'READY', clientId: 'c1' }), /missing mode/);
  assert.throws(() => validateMessage({ type: 'READY', clientId: 'c1', mode: 'invalid' }), /invalid mode/);
  assert.throws(() => validateMessage({ type: 'TICK', clientId: 'c1', frame: -1 }), /frame negative/);
});

test('validateMessage accepts well-formed', () => {
  assert.doesNotThrow(() => validateMessage({ type: 'JOIN', clientId: 'c1' }));
  assert.doesNotThrow(() => validateMessage({ type: 'READY', clientId: 'c1', mode: 'pvp' }));
  assert.doesNotThrow(() => validateMessage({ type: 'TICK', clientId: 'c1', frame: 0, actions: [] }));
});

test('createRoom initializes state', () => {
  const room = createRoom('r1', 'pvp');
  assert.equal(room.id, 'r1');
  assert.equal(room.mode, 'pvp');
  assert.equal(room.clients.size, 0);
  assert.equal(room.readyCount, 0);
  assert.equal(room.started, false);
});

test('handleMessage JOIN adds client and broadcasts', () => {
  const room = createRoom('r1', 'pvp');
  const out = [];
  const broadcast = msg => out.push(msg);
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, broadcast);
  assert.equal(room.clients.size, 1);
  assert.deepEqual(out, [{ type: 'PLAYER_JOINED', clientId: 'c1', playerCount: 1 }]);
});

test('handleMessage READY increments count and starts when both ready', () => {
  const room = createRoom('r1', 'pvp');
  const out = [];
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, msg => out.push(msg));
  handleMessage(room, { type: 'JOIN', clientId: 'c2' }, msg => out.push(msg));
  out.length = 0;
  handleMessage(room, { type: 'READY', clientId: 'c1', mode: 'pvp' }, msg => out.push(msg));
  assert.equal(room.readyCount, 1);
  assert.equal(room.started, false);
  handleMessage(room, { type: 'READY', clientId: 'c2', mode: 'pvp' }, msg => out.push(msg));
  assert.equal(room.readyCount, 2);
  assert.equal(room.started, true);
  const start = out.at(-1);
  assert.equal(start.type, 'GAME_START');
  assert.equal(start.seed, room.seed);
  assert.equal(start.levelId, 0);
  assert.equal(start.startInMs, 3000);
  assert.deepEqual(start.clients, ['c1', 'c2']);
});

test('handleMessage TICK buffers actions', () => {
  const room = createRoom('r1', 'pvp');
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, () => {});
  handleMessage(room, { type: 'JOIN', clientId: 'c2' }, () => {});
  handleMessage(room, { type: 'READY', clientId: 'c1', mode: 'pvp' }, () => {});
  handleMessage(room, { type: 'READY', clientId: 'c2', mode: 'pvp' }, () => {});
  room.started = true;
  const out = [];
  handleMessage(room, { type: 'TICK', clientId: 'c1', frame: 0, actions: [{ type: 'move', x: 10 }] }, msg => out.push(msg));
  assert.deepEqual(room.tickBuffer.get(0).get('c1'), [{ type: 'move', x: 10 }]);
  handleMessage(room, { type: 'TICK', clientId: 'c2', frame: 0, actions: [] }, msg => out.push(msg));
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'TICK_BATCH');
  assert.equal(out[0].frame, 0);
});

test('handleMessage LEVEL stores hostSide and relays it in LEVEL_SET/GAME_START', () => {
  const room = createRoom('r1', 'pvp');
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, () => {});
  handleMessage(room, { type: 'JOIN', clientId: 'c2' }, () => {});
  const out = [];
  handleMessage(room, { type: 'LEVEL', clientId: 'c1', levelId: 13, hostSide: 1 }, msg => out.push(msg));
  assert.equal(room.levelId, 13);
  assert.equal(room.hostSide, 1);
  assert.deepEqual(out.at(-1), { type: 'LEVEL_SET', levelId: 13, hostSide: 1, scenario: undefined, mapDef: undefined, seats: undefined });

  // guest cannot set level/side (host authority)
  out.length = 0;
  handleMessage(room, { type: 'LEVEL', clientId: 'c2', levelId: 0, hostSide: 0 }, msg => out.push(msg));
  assert.equal(room.levelId, 13);
  assert.equal(out.length, 0);

  handleMessage(room, { type: 'READY', clientId: 'c1', mode: 'pvp' }, () => {});
  handleMessage(room, { type: 'READY', clientId: 'c2', mode: 'pvp' }, msg => out.push(msg));
  assert.equal(out.at(-1).hostSide, 1);
});

test('validateMessage LEVEL rejects bad hostSide', () => {
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0, hostSide: 2 }), /hostSide must be 0 or 1/);
  assert.doesNotThrow(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0, hostSide: 0 }));
  assert.doesNotThrow(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0 }));
});

test('validateMessage LEVEL scenario guards', () => {
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0, scenario: 'x' }), /scenario must be an object/);
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0, scenario: [1] }), /scenario must be an object/);
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0, scenario: { nodes: 'x' } }), /scenario.nodes must be an array/);
  assert.doesNotThrow(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 0, scenario: { gold: [100, null], nodes: [], squads: [{ node: '1_1', owner: 0, unit: 2, n: 1 }] } }));
});

test('handleMessage LEVEL stores scenario and relays it; guest cannot set it', () => {
  const room = createRoom('r1', 'pvp');
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, () => {});
  handleMessage(room, { type: 'JOIN', clientId: 'c2' }, () => {});
  const out = [];
  const sc = { v: 1, levelId: 3, gold: [1000, 500], nodes: [], squads: [] };
  handleMessage(room, { type: 'LEVEL', clientId: 'c1', levelId: 3, hostSide: 0, scenario: sc }, msg => out.push(msg));
  assert.deepEqual(room.scenario, sc);
  assert.deepEqual(out.at(-1).scenario, sc);

  out.length = 0;
  handleMessage(room, { type: 'LEVEL', clientId: 'c2', levelId: 0, hostSide: 0, scenario: { v: 9 } }, msg => out.push(msg));
  assert.deepEqual(room.scenario, sc, 'guest scenario ignored');

  // disabling: host sends scenario null
  handleMessage(room, { type: 'LEVEL', clientId: 'c1', levelId: 3, hostSide: 0, scenario: null }, msg => out.push(msg));
  assert.equal(room.scenario, null);
});

test('validateMessage LEVEL mapDef guards', () => {
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 100, mapDef: 'x' }), /mapDef must be an object/);
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 100, mapDef: { nodes: 'x' } }), /mapDef.nodes must be an array/);
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 100, mapDef: { nodes: new Array(201).fill({}) } }), /mapDef.nodes too many/);
  assert.throws(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 100, mapDef: { nodes: [], edges: 'x' } }), /mapDef.edges must be an array/);
  assert.doesNotThrow(() => validateMessage({ type: 'LEVEL', clientId: 'c1', levelId: 100, mapDef: { name: 'm', baseLevel: 19, nodes: [{ id: 10, x: 1, y: 2, type: 'castle', color: 'green' }], edges: [] } }));
});

test('handleMessage LEVEL stores mapDef and relays it; guest cannot set it', () => {
  const room = createRoom('r1', 'pvp');
  handleMessage(room, { type: 'JOIN', clientId: 'c1' }, () => {});
  handleMessage(room, { type: 'JOIN', clientId: 'c2' }, () => {});
  const out = [];
  const md = { name: 'm', baseLevel: 19, nodes: [], edges: [] };
  handleMessage(room, { type: 'LEVEL', clientId: 'c1', levelId: 100, hostSide: 0, mapDef: md }, msg => out.push(msg));
  assert.deepEqual(room.mapDef, md);
  assert.deepEqual(out.at(-1).mapDef, md);
  out.length = 0;
  handleMessage(room, { type: 'LEVEL', clientId: 'c2', levelId: 0, hostSide: 0, mapDef: { v: 9 } }, msg => out.push(msg));
  assert.deepEqual(room.mapDef, md, 'guest mapDef ignored');
});
