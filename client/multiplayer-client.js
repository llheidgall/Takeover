export class MultiplayerClient {
  constructor(url, wsFactory = null) {
    this.url = url;
    this.ws = null;
    this.clientId = this.generateClientId();
    this.onMessage = null;
    this.wsFactory = wsFactory || ((url) => new WebSocket(url));
  }

  generateClientId() {
    return Math.random().toString(36).substring(2, 10);
  }

  connect() {
    this.ws = this.wsFactory(this.url);

    this.ws.addEventListener('open', () => {
      this.send({ type: 'JOIN', clientId: this.clientId });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (this.onMessage) {
        this.onMessage(msg);
      }
    });

    this.ws.addEventListener('error', (err) => {
      console.error('WebSocket error:', err);
    });

    this.ws.addEventListener('close', () => {
      console.log('WebSocket closed');
    });
  }

  send(msg) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  sendReady(mode) {
    this.send({ type: 'READY', clientId: this.clientId, mode });
  }

  sendTick(frame, actions) {
    this.send({ type: 'TICK', clientId: this.clientId, frame, actions });
  }

  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
