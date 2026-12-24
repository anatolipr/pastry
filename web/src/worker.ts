// eslint-disable-next-line import/no-unresolved -- provided by the Workers runtime
import { DurableObject } from 'cloudflare:workers';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
}

const MAX_DEVICES = 2;
const MAX_FRAME_BYTES = 1024 * 1024;
const IDLE_MS = 60 * 60 * 1000;

// Close codes, mirrored in src/client/app.ts.
const CLOSE_FULL = 4001;
const CLOSE_IDLE = 4002;
const CLOSE_REPLACED = 4003;

const ROOM_PATH = /^\/ws\/([A-Za-z0-9_-]{22})$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const room = ROOM_PATH.exec(url.pathname)?.[1];
    if (!room) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    if (request.headers.get('Origin') !== url.origin) {
      return new Response('Forbidden', { status: 403 });
    }
    if (!DEVICE_ID.test(url.searchParams.get('device') ?? '')) {
      return new Response('Bad device id', { status: 400 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
  },
} satisfies ExportedHandler<Env>;

/**
 * Relays opaque binary frames between at most two devices. Frames are
 * encrypted by the page and are never stored. The only thing written to
 * storage is the idle alarm.
 */
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answers keepalives without waking a hibernating object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const device = new URL(request.url).searchParams.get('device') as string;
    const { 0: client, 1: server } = new WebSocketPair();

    // A reconnecting device takes over its old socket, which may be dead but
    // not yet noticed, so it can never be locked out of its own room.
    const stale = this.ctx.getWebSockets(device);
    const others = this.open().filter((ws) => !stale.includes(ws));
    if (others.length >= MAX_DEVICES) {
      server.accept();
      server.close(CLOSE_FULL, 'Room is full');
      return new Response(null, { status: 101, webSocket: client });
    }
    for (const ws of stale) ws.close(CLOSE_REPLACED, 'Replaced');

    this.ctx.acceptWebSocket(server, [device]);
    await this.touch();
    this.announce([...others, server]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === 'string') {
      ws.close(1003, 'Binary frames only');
      return;
    }
    if (message.byteLength > MAX_FRAME_BYTES) {
      ws.close(1009, 'Too large');
      return;
    }
    await this.touch();
    for (const peer of this.open()) {
      if (peer !== ws) peer.send(message);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.left(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.left(ws);
  }

  async alarm(): Promise<void> {
    for (const ws of this.open()) ws.close(CLOSE_IDLE, 'Idle');
  }

  private async left(ws: WebSocket): Promise<void> {
    const remaining = this.open().filter((other) => other !== ws);
    if (remaining.length === 0) await this.ctx.storage.deleteAll();
    this.announce(remaining);
  }

  private open(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  private announce(sockets: WebSocket[]): void {
    const message = JSON.stringify({ devices: sockets.length });
    for (const ws of sockets) ws.send(message);
  }

  private touch(): Promise<void> {
    return this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
  }
}
