import { MultiplayerClient } from './multiplayer-client.js';

export class GameBridge {
  constructor(clientFactory = (url) => new MultiplayerClient(url)) {
    this.clientFactory = clientFactory;
    this.client = null;
    this.mode = null;
    this.seed = null;
    this.frame = 0;
    this.playerCount = 0;
    this.pendingActions = [];
    this.remoteActions = new Map();
    this.onStateUpdate = null;
  }

  init(serverUrl, mode) {
    this.mode = mode;
    this.client = this.clientFactory(serverUrl);
    this.client.onMessage = (msg) => this.handleServerMessage(msg);
    this.client.connect();
  }

  handleServerMessage(msg) {
    switch (msg.type) {
      case 'PLAYER_JOINED':
        this.playerCount = msg.playerCount;
        break;
      case 'GAME_START':
        this.seed = msg.seed;
        this.frame = 0;
        this.remoteActions = new Map();
        if (this.onStateUpdate) this.onStateUpdate({ ...msg });
        break;
      case 'TICK_BATCH':
        this.remoteActions.set(msg.frame, msg.actions);
        break;
      case 'ERROR':
        console.error('[bridge] server error:', msg.message);
        break;
    }
  }

  captureAction(action) {
    this.pendingActions.push(action);
  }

  tick() {
    if (!this.client) return;
    const actions = this.pendingActions;
    this.pendingActions = [];
    this.client.sendTick(this.frame, actions);
    this.frame++;
  }

  getRemoteActions(frame) {
    return this.remoteActions.get(frame) || {};
  }

  ready() {
    if (this.client) this.client.sendReady(this.mode);
  }

  disconnect() {
    if (this.client) this.client.disconnect();
  }
}
