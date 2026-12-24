// Runs against a live relay: BRIDGE_URL, or `npm run dev` on localhost:8787.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decrypt, encrypt, openSession, randomId } from '../src/client/crypto.ts';

const base = new URL(process.env.BRIDGE_URL ?? 'http://localhost:8787');

class Device {
  ws: WebSocket;
  private queue: unknown[] = [];
  private waiting: ((value: unknown) => void)[] = [];
  closed: Promise<number>;

  constructor(room: string, id = randomId(), origin = base.origin) {
    const url = new URL(`/ws/${room}?device=${id}`, base);
    url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    // Node's WebSocket accepts headers; browsers set Origin themselves.
    this.ws = new WebSocket(url, { headers: { Origin: origin } } as never);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onmessage = ({ data }) => {
      const next = this.waiting.shift();
      if (next) next(data);
      else this.queue.push(data);
    };
    this.closed = new Promise((resolve) => (this.ws.onclose = (event) => resolve(event.code)));
  }

  next(): Promise<unknown> {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No message within 5 s')), 5_000);
      this.waiting.push((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }

  async devices(): Promise<number> {
    return JSON.parse((await this.next()) as string).devices;
  }
}

test('two devices exchange encrypted text both ways', async () => {
  const { room, key } = await openSession(randomId());
  const a = new Device(room);
  assert.equal(await a.devices(), 1);
  const b = new Device(room);
  assert.equal(await b.devices(), 2);
  assert.equal(await a.devices(), 2);

  const text = 'héllo 🥐\n'.repeat(20_000);
  a.ws.send(await encrypt(key, { type: 'text', id: '1', text }));
  const frame = (await b.next()) as ArrayBuffer;
  assert.deepEqual(await decrypt(key, frame), { type: 'text', id: '1', text });
  const stranger = await openSession(randomId());
  await assert.rejects(decrypt(stranger.key, frame));

  b.ws.send(await encrypt(key, { type: 'ack', id: '1' }));
  assert.deepEqual(await decrypt(key, (await a.next()) as ArrayBuffer), { type: 'ack', id: '1' });

  a.ws.send('ping');
  assert.equal(await a.next(), 'pong');

  b.ws.close();
  assert.equal(await a.devices(), 1);
  a.ws.close();
});

test('third device is refused, and a reconnect replaces its own socket', async () => {
  const { room } = await openSession(randomId());
  const id = randomId();
  const a = new Device(room, id);
  await a.devices();
  const b = new Device(room);
  await b.devices();

  const c = new Device(room);
  assert.equal(await c.closed, 4001);

  const again = new Device(room, id);
  assert.equal(await again.devices(), 2);
  assert.equal(await a.closed, 4003);
  again.ws.close();
  b.ws.close();
});

test('oversized frames and foreign origins are rejected', async () => {
  const { room } = await openSession(randomId());
  const a = new Device(room);
  await a.devices();
  a.ws.send(new Uint8Array(1024 * 1024 + 1));
  assert.equal(await a.closed, 1009);

  const foreign = new Device(room, randomId(), 'https://example.com');
  assert.equal(await foreign.closed, 1006);
});

test('page is served with a strict content security policy', async () => {
  const response = await fetch(base);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  assert.equal((await fetch(new URL('/app.js', base))).status, 200);
});
