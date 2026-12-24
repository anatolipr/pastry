import qrcode from 'qrcode-generator';
import { decrypt, encrypt, isSecret, openSession, randomId, type Message } from './crypto';

const MAX_FRAME_BYTES = 1024 * 1024;
const PING_MS = 25_000;
const PONG_TIMEOUT_MS = 8_000;
const ACK_TIMEOUT_MS = 6_000;
const MAX_RETRY_MS = 15_000;

// Close codes, mirrored in src/worker.ts.
const CLOSE_FULL = 4001;
const CLOSE_IDLE = 4002;
const CLOSE_REPLACED = 4003;

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const statusEl = byId('status');
const pairSection = byId('pair');
const qrEl = byId('qr');
const copyLinkButton = byId<HTMLButtonElement>('copy-link');
const reconnectButton = byId<HTMLButtonElement>('reconnect');
const pasteButton = byId<HTMLButtonElement>('paste');
const draft = byId<HTMLTextAreaElement>('draft');
const sendButton = byId<HTMLButtonElement>('send');
const sendResult = byId('send-result');
const receivedSection = byId('received');
const receivedText = byId<HTMLTextAreaElement>('received-text');
const copyButton = byId<HTMLButtonElement>('copy');
const copyResult = byId('copy-result');
const autoCopy = byId<HTMLInputElement>('auto-copy');
const newLinkButton = byId<HTMLButtonElement>('new-link');

let secret = location.hash.slice(1);
if (!isSecret(secret)) {
  secret = randomId();
  history.replaceState(null, '', `#${secret}`);
}
const session = await openSession(secret);
const device = deviceId();

let socket: WebSocket | undefined;
let devices = 0;
let retryMs = 1_000;
let retryTimer: number | undefined;
let pongTimer: number | undefined;
let stopped = false;
const pendingAcks = new Map<string, number>();

function deviceId(): string {
  // Per tab, so that a reload takes over its own slot in the room.
  let id = sessionStorage.getItem('device');
  if (!id) {
    id = randomId();
    sessionStorage.setItem('device', id);
  }
  return id;
}

function connect(): void {
  clearTimeout(retryTimer);
  clearTimeout(pongTimer);
  stopped = false;
  devices = 0;
  render('Connecting…');

  const url = new URL(`/ws/${session.room}?device=${device}`, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  socket = ws;

  ws.onmessage = async (event) => {
    if (ws !== socket) return;
    if (event.data === 'pong') {
      clearTimeout(pongTimer);
    } else if (typeof event.data === 'string') {
      devices = (JSON.parse(event.data) as { devices: number }).devices;
      retryMs = 1_000;
      render(devices > 1 ? 'Connected to your other device' : 'Waiting for your other device');
    } else {
      await receive(event.data as ArrayBuffer);
    }
  };
  ws.onclose = (event) => {
    if (ws !== socket) return;
    devices = 0;
    if (event.code === CLOSE_FULL) {
      stop('Two devices already use this link. Make a new link instead.');
    } else if (event.code === CLOSE_IDLE) {
      stop('Disconnected after an hour without use.');
    } else if (event.code === CLOSE_REPLACED) {
      stop('This link is open in a copy of this tab.');
    } else {
      render('Connection lost. Reconnecting…');
      retryTimer = window.setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    }
  };
}

function stop(message: string): void {
  stopped = true;
  render(message);
}

function ping(): void {
  const ws = socket;
  if (ws?.readyState !== WebSocket.OPEN) return;
  ws.send('ping');
  clearTimeout(pongTimer);
  // A phone that slept can hold a socket that looks open but is dead.
  pongTimer = window.setTimeout(() => {
    if (ws !== socket) return;
    ws.close();
    connect();
  }, PONG_TIMEOUT_MS);
}

function render(status: string): void {
  const paired = devices > 1;
  statusEl.textContent = status;
  statusEl.dataset.state = paired ? 'on' : stopped ? 'off' : 'wait';
  pairSection.hidden = paired || stopped;
  reconnectButton.hidden = !stopped;
  pasteButton.disabled = !paired;
  sendButton.disabled = !paired;
}

async function sendText(text: string): Promise<void> {
  if (!text) {
    sendResult.textContent = 'Clipboard has no text.';
    return;
  }
  if (devices < 2 || socket?.readyState !== WebSocket.OPEN) {
    sendResult.textContent = 'Not sent. Connect your other device first.';
    return;
  }
  const id = randomId();
  const frame = await encrypt(session.key, { type: 'text', id, text });
  if (frame.byteLength > MAX_FRAME_BYTES) {
    sendResult.textContent = 'Not sent. Text is over the 1 MB limit.';
    return;
  }
  sendResult.textContent = 'Sending…';
  pendingAcks.set(
    id,
    window.setTimeout(() => {
      pendingAcks.delete(id);
      sendResult.textContent = 'No answer. Check that the page is open on your other device.';
    }, ACK_TIMEOUT_MS),
  );
  socket.send(frame);
}

async function receive(frame: ArrayBuffer): Promise<void> {
  let message: Message;
  try {
    message = await decrypt(session.key, frame);
  } catch {
    return; // Not from a device that holds this link's secret.
  }
  if (message.type === 'ack') {
    clearTimeout(pendingAcks.get(message.id));
    if (pendingAcks.delete(message.id)) sendResult.textContent = 'Delivered.';
    return;
  }
  receivedText.value = message.text;
  receivedSection.hidden = false;
  copyResult.textContent = '';
  socket?.send(await encrypt(session.key, { type: 'ack', id: message.id }));
  if (autoCopy.checked) await copyReceived(true);
}

async function copyReceived(automatic: boolean): Promise<void> {
  try {
    await navigator.clipboard.writeText(receivedText.value);
    copyResult.textContent = automatic ? 'Copied automatically.' : 'Copied.';
  } catch {
    // Many browsers only allow a copy that follows a tap or click.
    copyResult.textContent = automatic ? 'Press Copy to put it on this clipboard.' : 'Copy failed.';
    if (!automatic) receivedText.select();
  }
}

pasteButton.onclick = async () => {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    sendResult.textContent = 'Clipboard access was refused. Paste into the box, then press Send.';
    draft.focus();
    return;
  }
  await sendText(text);
};

sendButton.onclick = async () => {
  await sendText(draft.value);
};

// Cmd/Ctrl+V anywhere except the text box sends straight away.
document.addEventListener('paste', (event) => {
  if (event.target === draft) return;
  event.preventDefault();
  void sendText(event.clipboardData?.getData('text/plain') ?? '');
});

copyButton.onclick = () => copyReceived(false);

copyLinkButton.onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    copyLinkButton.textContent = 'Link copied';
  } catch {
    copyLinkButton.textContent = 'Copy it from the address bar';
  }
  setTimeout(() => (copyLinkButton.textContent = 'Copy link'), 2_000);
};

newLinkButton.onclick = () => {
  location.hash = randomId();
};
reconnectButton.onclick = connect;
window.addEventListener('hashchange', () => location.reload());

autoCopy.checked = localStorage.getItem('auto-copy') !== 'off';
autoCopy.onchange = () => localStorage.setItem('auto-copy', autoCopy.checked ? 'on' : 'off');

document.addEventListener('visibilitychange', () => {
  if (document.hidden || stopped) return;
  if (socket?.readyState === WebSocket.OPEN) ping();
  else if (socket?.readyState !== WebSocket.CONNECTING) connect();
});
setInterval(ping, PING_MS);

const qr = qrcode(0, 'M');
qr.addData(location.href);
qr.make();
qrEl.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });

connect();
