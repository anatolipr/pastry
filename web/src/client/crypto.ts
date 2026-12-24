// The link's #fragment carries one random secret. The room id and the AES key
// are derived from it separately, so knowing the room id (which the relay
// sees) reveals nothing about the key (which it never sees).

const IV_BYTES = 12;
const SECRET = /^[A-Za-z0-9_-]{22}$/;

export type Message =
  | { type: 'text'; id: string; text: string }
  | { type: 'ack'; id: string };

export interface Session {
  room: string;
  key: CryptoKey;
}

export function randomId(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export function isSecret(value: string): boolean {
  return SECRET.test(value);
}

export async function openSession(secret: string): Promise<Session> {
  const base = await crypto.subtle.importKey('raw', fromBase64Url(secret), 'HKDF', false, [
    'deriveBits',
    'deriveKey',
  ]);
  const hkdf = (info: string) => ({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(),
    info: new TextEncoder().encode(info),
  });
  const room = await crypto.subtle.deriveBits(hkdf('pastry-bridge room v1'), base, 128);
  const key = await crypto.subtle.deriveKey(
    hkdf('pastry-bridge key v1'),
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { room: toBase64Url(new Uint8Array(room)), key };
}

/** Frame layout: 12-byte IV, then AES-GCM ciphertext. */
export async function encrypt(key: CryptoKey, message: Message): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify(message));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  const frame = new Uint8Array(IV_BYTES + sealed.byteLength);
  frame.set(iv);
  frame.set(new Uint8Array(sealed), IV_BYTES);
  return frame.buffer;
}

export async function decrypt(key: CryptoKey, frame: ArrayBuffer): Promise<Message> {
  const iv = new Uint8Array(frame, 0, IV_BYTES);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    new Uint8Array(frame, IV_BYTES),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as Message;
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
