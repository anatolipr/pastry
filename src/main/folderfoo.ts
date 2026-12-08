// folderfoo client for the main process. Calls go out from Node with a
// bearer token (folderfoo's /login and /refresh return one), so there is no
// CORS or third-party-cookie problem and each account stays separate.
// Tokens are encrypted at rest with Electron's safeStorage (macOS Keychain).
import { app, safeStorage } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from './spaces';
import type { AccountInfo } from '../shared-types';

export const TENANT_ID = 'pstr';
export const DEFAULT_HOST = 'https://files.cuul.cc';

interface StoredAccount {
  id: string;
  host: string;
  username: string;
  fullname?: string;
  token?: string; // safeStorage-encrypted, base64
}

const accountsPath = () => path.join(app.getPath('userData'), 'accounts.json');

function readAccounts(): StoredAccount[] {
  try {
    const raw = JSON.parse(fs.readFileSync(accountsPath(), 'utf-8'));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeAccounts(list: StoredAccount[]): void {
  writeJson(accountsPath(), list);
}

function encrypt(token: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this system');
  return safeStorage.encryptString(token).toString('base64');
}

function decrypt(stored: string | undefined): string | null {
  if (!stored) return null;
  try {
    return safeStorage.decryptString(Buffer.from(stored, 'base64'));
  } catch {
    return null;
  }
}

function toInfo(a: StoredAccount): AccountInfo {
  return { id: a.id, host: a.host, username: a.username, fullname: a.fullname, loggedIn: !!a.token };
}

export function listAccounts(): AccountInfo[] {
  return readAccounts().map(toInfo);
}

export function getAccount(id: string): AccountInfo | undefined {
  const a = readAccounts().find((x) => x.id === id);
  return a ? toInfo(a) : undefined;
}

function normalizeHost(host: string): string {
  const h = (host || DEFAULT_HOST).trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(h)) throw new Error('Host must start with http:// or https://');
  return h;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function readError(res: Response): Promise<string> {
  try {
    const body = await res.json() as { error?: string };
    return body.error || `${res.status} ${res.statusText}`;
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

/** Logs in (or re-logs in) and stores the account. Returns the account info. */
export async function login(hostInput: string, username: string, password: string): Promise<AccountInfo> {
  const host = normalizeHost(hostInput);
  const res = await fetch(`${host}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Tenant-Id': TENANT_ID },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) throw new HttpError(res.status, await readError(res));
  const body = await res.json() as { username: string; fullname?: string; token?: string };
  if (!body.token) throw new Error('This folderfoo server does not return API tokens');
  const list = readAccounts();
  const existing = list.find((a) => a.host === host && a.username === body.username);
  const account: StoredAccount = {
    id: existing?.id ?? crypto.randomUUID(),
    host,
    username: body.username,
    fullname: body.fullname,
    token: encrypt(body.token),
  };
  writeAccounts([...list.filter((a) => a.id !== account.id), account]);
  return toInfo(account);
}

/** Forgets the token but keeps the account, so spaces keep their link to it. */
export async function logout(id: string): Promise<void> {
  const list = readAccounts();
  const a = list.find((x) => x.id === id);
  if (!a) return;
  const token = decrypt(a.token);
  if (token) {
    fetch(`${a.host}/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
  }
  writeAccounts(list.map((x) => (x.id === id ? { ...x, token: undefined } : x)));
}

export function removeAccount(id: string): void {
  writeAccounts(readAccounts().filter((a) => a.id !== id));
}

async function refresh(a: StoredAccount): Promise<string | null> {
  const token = decrypt(a.token);
  if (!token) return null;
  const res = await fetch(`${a.host}/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    if (res.status === 401) writeAccounts(readAccounts().map((x) => (x.id === a.id ? { ...x, token: undefined } : x)));
    return null;
  }
  const body = await res.json() as { token?: string };
  if (!body.token) return null;
  writeAccounts(readAccounts().map((x) => (x.id === a.id ? { ...x, token: encrypt(body.token!) } : x)));
  return body.token;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | undefined>;
}

/** Authenticated JSON request. Refreshes the token once on 401. */
export async function request<T = unknown>(accountId: string, route: string, opts: RequestOptions = {}): Promise<T> {
  const a = readAccounts().find((x) => x.id === accountId);
  if (!a) throw new Error('Unknown folderfoo account');
  let token = decrypt(a.token);
  if (!token) throw new HttpError(401, `Not logged in to ${a.host} as ${a.username}`);

  const qs = opts.query
    ? Object.entries(opts.query).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`).join('&')
    : '';
  const url = `${a.host}${route}${qs ? `?${qs}` : ''}`;
  const send = (t: string) => fetch(url, {
    method: opts.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${t}`,
      'X-Tenant-Id': TENANT_ID,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  let res = await send(token);
  if (res.status === 401) {
    token = await refresh(a);
    if (!token) throw new HttpError(401, `Session expired for ${a.username} on ${a.host} - log in again`);
    res = await send(token);
  }
  if (!res.ok) throw new HttpError(res.status, await readError(res));
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** A folderfoo file address: "owner:folder/path:name" (owner may be empty). */
export function address(owner: string | undefined, folderPath: string, name: string): string {
  return encodeURIComponent(`${owner ?? ''}:${folderPath}:${name}`);
}

export interface RemoteFile {
  name: string;
  modifiedAt: string;
}

/** Non-recursive listing of one folder. A folder that does not exist is empty. */
export async function listFolder(accountId: string, owner: string | undefined, folder: string): Promise<RemoteFile[]> {
  try {
    return await request<RemoteFile[]>(accountId, '/files', { query: { folder, owner } });
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return [];
    throw e;
  }
}

export function saveFile(accountId: string, owner: string | undefined, folder: string, name: string, data: unknown): Promise<unknown> {
  return request(accountId, `/save/${address(owner, folder, name)}`, { method: 'POST', body: data });
}

export function readFile<T>(accountId: string, owner: string | undefined, folder: string, name: string): Promise<T> {
  return request<T>(accountId, `/data/${address(owner, folder, name)}`);
}

export async function trashFile(accountId: string, owner: string | undefined, folder: string, name: string): Promise<void> {
  try {
    await request(accountId, `/trash/${address(owner, folder, name)}`, { method: 'POST', query: { owner } });
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return;
    throw e;
  }
}

/** Anonymous read of a public link (no account needed). */
export async function publicGet<T>(host: string, route: string): Promise<T> {
  const res = await fetch(`${host}${route}`);
  if (!res.ok) throw new HttpError(res.status, await readError(res));
  return res.json() as Promise<T>;
}
