const KNOWN_TYPES = ['JOIN', 'READY', 'TICK'];

export function validateMessage(msg) {
  if (!msg || typeof msg !== 'object') throw new Error('not an object');
  if (!msg.type) throw new Error('missing type');
  if (typeof msg.type !== 'string') throw new Error('type not string');
  if (!KNOWN_TYPES.includes(msg.type)) throw new Error(`unknown type: ${msg.type}`);
  if (msg.clientId === undefined || msg.clientId === null) throw new Error('missing clientId');
  if (typeof msg.clientId !== 'string' || msg.clientId === '') throw new Error('clientId empty');

  if (msg.type === 'READY') {
    if (!msg.mode) throw new Error('missing mode');
    if (!['pvp', 'coop'].includes(msg.mode)) throw new Error('invalid mode');
  }
  if (msg.type === 'TICK') {
    if (typeof msg.frame !== 'number' || msg.frame < 0) throw new Error('frame negative');
  }
}

export function createRoom(id, mode) {
  return {
    id,
    mode,
    clients: new Map(),
    readyCount: 0,
    started: false,
    seed: Math.floor(Math.random() * 1e9),
    tickBuffer: new Map(),
  };
}

export function handleMessage(room, msg, broadcast) {
  if (msg.type === 'JOIN') {
    room.clients.set(msg.clientId, { id: msg.clientId, ready: false });
    broadcast({ type: 'PLAYER_JOINED', clientId: msg.clientId, playerCount: room.clients.size });
  }

  if (msg.type === 'READY') {
    const client = room.clients.get(msg.clientId);
    if (client && !client.ready) {
      client.ready = true;
      room.readyCount++;
      if (room.readyCount === room.clients.size && room.clients.size === 2) {
        room.started = true;
        broadcast({ type: 'GAME_START', seed: room.seed, clients: Array.from(room.clients.keys()) });
      }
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
}
