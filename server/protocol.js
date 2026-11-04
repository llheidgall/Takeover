const KNOWN_TYPES = ['JOIN', 'READY', 'TICK', 'LEVEL', 'HASH', 'CHAT', 'MATCH_END', 'LOG'];

export function validateMessage(msg) {
  if (!msg || typeof msg !== 'object') throw new Error('not an object');
  if (!msg.type) throw new Error('missing type');
  if (typeof msg.type !== 'string') throw new Error('type not string');
  if (!KNOWN_TYPES.includes(msg.type)) throw new Error(`unknown type: ${msg.type}`);
  if (msg.clientId === undefined || msg.clientId === null) throw new Error('missing clientId');
  if (typeof msg.clientId !== 'string' || msg.clientId === '') throw new Error('clientId empty');

  if (msg.type === 'JOIN') {
    if (msg.roomCode !== undefined && (typeof msg.roomCode !== 'string' || msg.roomCode === ''))
      throw new Error('roomCode must be a non-empty string');
  }
  if (msg.type === 'READY') {
    if (!msg.mode) throw new Error('missing mode');
    if (!['pvp', 'coop'].includes(msg.mode)) throw new Error('invalid mode');
  }
  if (msg.type === 'TICK') {
    if (typeof msg.frame !== 'number' || msg.frame < 0) throw new Error('frame negative');
  }
  if (msg.type === 'LEVEL') {
    if (!Number.isInteger(msg.levelId) || msg.levelId < 0) throw new Error('levelId must be a non-negative integer');
    if (msg.hostSide !== undefined && ![0, 1].includes(msg.hostSide)) throw new Error('hostSide must be 0 or 1');
    if (msg.scenario !== undefined && msg.scenario !== null) {
      const sc = msg.scenario;
      if (typeof sc !== 'object' || Array.isArray(sc)) throw new Error('scenario must be an object');
      if (JSON.stringify(sc).length > 65536) throw new Error('scenario too large');
      if (sc.nodes !== undefined && !Array.isArray(sc.nodes)) throw new Error('scenario.nodes must be an array');
      if (sc.squads !== undefined && !Array.isArray(sc.squads)) throw new Error('scenario.squads must be an array');
    }
    if (msg.seats !== undefined && msg.seats !== null) {
      if (!Array.isArray(msg.seats) || msg.seats.length < 2 || msg.seats.length > 8) throw new Error('seats must be an array of 2-8 entries');
      if (!msg.seats.every(x => /^p[1-4]$/.test(x) || x === 'cpu')) throw new Error('seats entries must be p1-p4/cpu');
    }
    if (msg.mapDef !== undefined && msg.mapDef !== null) {
      const md = msg.mapDef;
      if (typeof md !== 'object' || Array.isArray(md)) throw new Error('mapDef must be an object');
      if (JSON.stringify(md).length > 131072) throw new Error('mapDef too large');
      if (!Array.isArray(md.nodes)) throw new Error('mapDef.nodes must be an array');
      if (md.nodes.length > 200) throw new Error('mapDef.nodes too many');
      if (md.edges !== undefined && !Array.isArray(md.edges)) throw new Error('mapDef.edges must be an array');
    }
  }
  if (msg.type === 'HASH') {
    if (typeof msg.frame !== 'number' || msg.frame < 0) throw new Error('frame negative');
    if (typeof msg.hash !== 'string' || msg.hash === '') throw new Error('hash must be a non-empty string');
  }
  if (msg.type === 'CHAT') {
    if (typeof msg.text !== 'string' || msg.text === '') throw new Error('text must be a non-empty string');
  }
  if (msg.type === 'MATCH_END') {
    if (!['win', 'lose'].includes(msg.result)) throw new Error('result must be win or lose');
  }
  if (msg.type === 'LOG') {
    if (typeof msg.text !== 'string' || msg.text === '') throw new Error('text must be a non-empty string');
  }
}

export function createRoom(id, mode, code = null) {
  return {
    id,
    code,
    mode,
    levelId: 0,
    hostSide: 0,
    scenario: null,
    mapDef: null,
    seats: null,
    companyId: null,
    companyXp: null,
    levels: null,
    clients: new Map(),
    readyCount: 0,
    started: false,
    seed: Math.floor(Math.random() * 1e9),
    tickBuffer: new Map(),
  };
}

// a match starts when every seat in the room is ready. Evaluated on READY *and*
// after a leave: when a not-ready player drops out the remaining players are
// suddenly all ready, and the old code only checked on READY — the room then
// sat there fully ready and never started.
export function startIfAllReady(room, broadcast) {
  if (room.started || room.clients.size < 2) return false;
  if (room.readyCount !== room.clients.size) return false;
  room.started = true;
  broadcast({ type: 'GAME_START', seed: room.seed, levelId: room.levelId, hostSide: room.hostSide,
    seats: room.seats || undefined, scenario: room.scenario || undefined, mapDef: room.mapDef || undefined, companyId: room.companyId,
    companyXp: room.companyXp, startInMs: 3000, clients: Array.from(room.clients.keys()) });
  return true;
}

// back to waiting after a match: the room keeps its level / seats / scenario
// (so "再来一局" replays the same setup) but drops the finished match's ready
// state, tick backlog and seed — without this the room stayed `started`
// forever and every later READY was ignored, so a rematch was impossible
export function resetRoom(room) {
  room.started = false;
  room.readyCount = 0;
  room.clients.forEach(c => { c.ready = false; });
  if (room.tickBuffer) room.tickBuffer.clear();
  if (room.seenHashes) room.seenHashes.clear();
  room.desyncLogged = false;
  room.seed = Math.floor(Math.random() * 1e9);
  return room;
}

// seat normalization for the CURRENT player count: p1..pK must each appear
// exactly once (K = players in the room); every other slot is cpu. Joins
// convert cpu slots in order; leaves/promotions demote out-of-range tokens.
export function normalizeRoomSeats(room) {
  let seats = Array.isArray(room.seats) && room.seats.length ? room.seats.slice() : null;
  const K = Math.min(room.clients.size, 4);
  if (!seats) return room.seats;
  for (let i = 1; i <= K; i++) {
    const tok = 'p' + i;
    if (!seats.includes(tok)) {
      const idx = seats.indexOf('cpu');
      if (idx >= 0) seats[idx] = tok;
      else if (seats.length < 8) seats.push(tok);   // grow: a slot per new player
      else seats[seats.length - 1] = tok;
    }
  }
  for (let i = K + 1; i <= 4; i++) {
    const tok = 'p' + i;
    let idx;
    while ((idx = seats.indexOf(tok)) >= 0) seats[idx] = 'cpu';
  }
  room.seats = seats;
  return seats;
}

export function handleMessage(room, msg, broadcast, broadcastLobby) {
  if (msg.type === 'JOIN') {
    room.clients.set(msg.clientId, { id: msg.clientId, ready: false });
    broadcast({ type: 'PLAYER_JOINED', clientId: msg.clientId, playerCount: room.clients.size });
  }

  if (msg.type === 'READY') {
    const client = room.clients.get(msg.clientId);
    if (client && !client.ready) {
      client.ready = true;
      room.readyCount++;
      startIfAllReady(room, broadcast);
    }
  }

  if (msg.type === 'TICK' && room.started) {
    if (!room.tickBuffer.has(msg.frame)) {
      room.tickBuffer.set(msg.frame, new Map());
    }
    room.tickBuffer.get(msg.frame).set(msg.clientId, msg.actions || []);

    if (room.tickBuffer.get(msg.frame).size === room.clients.size) {
      const batch = {};
      for (const [cid, actions] of room.tickBuffer.get(msg.frame)) {
        batch[cid] = actions;
      }
      broadcast({ type: 'TICK_BATCH', frame: msg.frame, actions: batch });
      room.tickBuffer.delete(msg.frame);
    }
  }

  if (msg.type === 'LEVEL' && !room.started) {
    const host = room.clients.keys().next().value;   // join order: first client is the host
    if (msg.clientId === host) {
      room.levelId = msg.levelId;
      if (msg.hostSide !== undefined) room.hostSide = msg.hostSide;
      room.scenario = msg.scenario === undefined ? room.scenario : msg.scenario;
      room.mapDef = msg.mapDef === undefined ? room.mapDef : msg.mapDef;
      if (msg.seats !== undefined) room.seats = msg.seats;
      if (room.seats) normalizeRoomSeats(room);
      broadcast({ type: 'LEVEL_SET', levelId: room.levelId, hostSide: room.hostSide, seats: room.seats || undefined, scenario: room.scenario || undefined, mapDef: room.mapDef || undefined });
    }
  }

  if (msg.type === 'HASH' && room.started) {
    broadcast({ type: 'HASH', clientId: msg.clientId, frame: msg.frame, hash: msg.hash });
  }

  if (msg.type === 'CHAT') {
    broadcast({ type: 'CHAT', clientId: msg.clientId, text: String(msg.text).slice(0, 200) });
  }

  if (msg.type === 'MATCH_END') {
    // relayed even when the room already left `started`: both pages report
    // their own result, and the later report still needs to reach the peer
    broadcast({ type: 'MATCH_END', clientId: msg.clientId, result: msg.result });
    if (room.started) {
      resetRoom(room);
      if (broadcastLobby) broadcastLobby();
    }
  }
}
