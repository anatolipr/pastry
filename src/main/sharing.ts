// Sharing pins and actions by URL, and importing them from a URL.
//
// Share out: the chosen items are copied (a snapshot) into
// pastry/shared/<slug>/ in the sharer's folderfoo storage, and a public link
// is created for that folder. Later local edits do not reach the copy.
//
// Import: a public link is read anonymously, every Pastry item in it is
// offered in a preview, and only the items the user ticks are added, with
// new ids and a `source` record.
import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionEntry, ImportCandidate, ImportPreview, PinnedEntry, SharedLinkInfo } from '../shared-types';
import { getAccount, publicGet, request, saveFile, HttpError } from './folderfoo';
import { bumpVersion, getSpace, readSpaceData, writeJson, writeSpaceData, type DataPart } from './spaces';
import { parseRemote, portableEntry, remoteName, toRemote } from './sync';

type Entry = PinnedEntry | ActionEntry;

let onLocalChange: (spaceId: string, part: DataPart, version: number) => void = () => undefined;
export function setSharingHooks(h: { onLocalChange: typeof onLocalChange }): void {
  onLocalChange = h.onLocalChange;
}

// ---------------------------------------------------------------------------
// Secret scan
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/\bsk-[A-Za-z0-9_-]{20,}/, 'API secret key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'JWT'],
  [/\b(api[_-]?key|secret|token|passw(?:or)?d|pwd)\b\s*[:=]\s*['"]?[^\s'"]{6,}/i, 'password or key assignment'],
];

function entryText(entry: Entry): string {
  const e = entry as unknown as Record<string, unknown>;
  return ['text', 'htmlContent', 'command', 'url', 'workingDirectory']
    .map((k) => (typeof e[k] === 'string' ? e[k] as string : ''))
    .concat(Array.isArray(e.steps) ? (e.steps as Array<{ value: string }>).map((s) => s.value) : [])
    .join('\n');
}

/** Warnings to show before sharing, one per suspicious item. */
export function checkShare(items: { pins: PinnedEntry[]; actions: ActionEntry[] }): string[] {
  const warnings: string[] = [];
  for (const pin of items.pins) {
    if (pin.hidden) warnings.push(`"${pin.name}" is a hidden pin`);
  }
  for (const entry of [...items.pins, ...items.actions]) {
    const text = entryText(entry);
    const hit = SECRET_PATTERNS.find(([re]) => re.test(text));
    if (hit) warnings.push(`"${entry.name}" looks like it contains a ${hit[1]}`);
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Share out
// ---------------------------------------------------------------------------

const linksPath = () => path.join(app.getPath('userData'), 'shared-links.json');

function readLinks(): SharedLinkInfo[] {
  try {
    const raw = JSON.parse(fs.readFileSync(linksPath(), 'utf-8'));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function accountForSpace(spaceId: string): string {
  const space = getSpace(spaceId);
  if (!space || space.sync.mode === 'local') {
    throw new Error('Connect this space to a folderfoo account (Spaces → Sync) to share from it');
  }
  const account = getAccount(space.sync.accountId);
  if (!account?.loggedIn) throw new Error('Log in to this space\'s folderfoo account to share');
  return space.sync.accountId;
}

export async function shareItems(spaceId: string, items: { pins: PinnedEntry[]; actions: ActionEntry[] }): Promise<SharedLinkInfo> {
  const count = items.pins.length + items.actions.length;
  if (count === 0) throw new Error('Nothing selected to share');
  const accountId = accountForSpace(spaceId);
  const account = getAccount(accountId)!;
  const slug = crypto.randomBytes(6).toString('hex');
  const folder = `pastry/shared/${slug}`;

  for (const pin of items.pins) {
    await saveFile(accountId, undefined, folder, remoteName('pin', pin.id), toRemote('pin', pin));
  }
  for (const action of items.actions) {
    await saveFile(accountId, undefined, folder, remoteName('action', action.id), toRemote('action', action));
  }
  const link = await request<{ id: string; token: string; expiresAt?: string }>(accountId, '/public-links', {
    method: 'POST',
    body: { path: folder, type: 'folder' },
  });
  const names = [...items.pins, ...items.actions].map((e) => e.name);
  const info: SharedLinkInfo = {
    id: link.id,
    url: `${account.host}/p/${link.token}`,
    label: names.length === 1 ? names[0] : `${names[0]} + ${names.length - 1} more`,
    folder,
    expiresAt: link.expiresAt,
    accountId,
  };
  writeJson(linksPath(), [info, ...readLinks()]);
  return info;
}

export function listSharedLinks(): SharedLinkInfo[] {
  return readLinks();
}

/** Revokes the link and trashes its snapshot folder. */
export async function revokeSharedLink(id: string): Promise<void> {
  const link = readLinks().find((l) => l.id === id);
  if (!link) return;
  try {
    await request(link.accountId, `/public-links/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404)) throw e;
  }
  try {
    await request(link.accountId, `/folders/${link.folder}`, { method: 'DELETE' });
  } catch {
    // The snapshot may already be gone; the link itself is revoked either way.
  }
  writeJson(linksPath(), readLinks().filter((l) => l.id !== id));
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const SHARE_URL = /^(https?:\/\/[^/\s]+)\/(?:p|public)\/([A-Za-z0-9._~-]+)\/?$/;

/** Returns { host, token } for a folderfoo public link, else null. */
export function parseShareUrl(text: string): { host: string; token: string } | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('pastry://')) {
    try {
      const inner = new URL(trimmed).searchParams.get('url');
      return inner ? parseShareUrl(inner) : null;
    } catch {
      return null;
    }
  }
  const m = SHARE_URL.exec(trimmed);
  return m ? { host: m[1], token: m[2] } : null;
}

interface PublicListing {
  type: 'file' | 'folder';
  path: string;
  content?: unknown;
  files?: Array<{ name: string; folderPath: string }>;
}

const previewCache = new Map<string, Array<{ kind: 'pin' | 'action'; path: string; entry: Entry }>>();

async function fetchShared(url: string): Promise<Array<{ kind: 'pin' | 'action'; path: string; entry: Entry }>> {
  const parsed = parseShareUrl(url);
  if (!parsed) throw new Error('Not a shared-items link');
  const { host, token } = parsed;
  const t = encodeURIComponent(token);
  const listing = await publicGet<PublicListing>(host, `/public/${t}`);
  const found: Array<{ kind: 'pin' | 'action'; path: string; entry: Entry }> = [];
  if (listing.type === 'folder') {
    for (const f of (listing.files ?? []).slice(0, 200)) {
      const rel = f.folderPath ? `${f.folderPath}/${f.name}` : f.name;
      const res = await fetch(`${host}/public/${t}/file?path=${encodeURIComponent(rel)}`);
      if (!res.ok) continue;
      const item = parseRemote(await res.text());
      if (item) found.push({ ...item, path: rel });
    }
  } else {
    const item = parseRemote(listing.content);
    if (item) found.push({ ...item, path: listing.path });
  }
  if (found.length === 0) throw new Error('This link has no Pastry pins or actions');
  previewCache.set(url, found);
  return found;
}

function sameContent(kind: 'pin' | 'action', a: Entry, b: Entry): boolean {
  const strip = (e: Entry) => {
    const p = portableEntry(kind, e) as unknown as Record<string, unknown>;
    delete p.id; delete p.createdAt; delete p.pinnedAt; delete p.source; delete p.tags;
    return JSON.stringify(p);
  };
  return strip(a) === strip(b);
}

export async function previewImport(url: string, targetSpaceId: string): Promise<ImportPreview> {
  const found = await fetchShared(url);
  const data = readSpaceData(targetSpaceId);
  const items: ImportCandidate[] = found.map((f, i) => {
    const local = (f.kind === 'pin' ? data.pinned : data.actions) as Entry[];
    const conflict = local.some((e) => sameContent(f.kind, e, f.entry))
      ? 'identical'
      : local.some((e) => e.name === f.entry.name) ? 'name' : 'none';
    return { key: String(i), kind: f.kind, path: f.path, entry: f.entry, conflict };
  });
  return { url, items };
}

export async function importItems(url: string, targetSpaceId: string, keys: string[], replaceKeys: string[]): Promise<number> {
  if (!getSpace(targetSpaceId)) throw new Error('Unknown space');
  const found = previewCache.get(url) ?? await fetchShared(url);
  const chosen = keys.map((k) => ({ key: k, item: found[Number(k)] })).filter((c) => c.item);
  const replace = new Set(replaceKeys);
  const now = Date.now();
  const data = readSpaceData(targetSpaceId);
  let pinned = data.pinned;
  let actions = data.actions;
  const newPins: PinnedEntry[] = [];
  const newActions: ActionEntry[] = [];

  for (const { key, item } of chosen) {
    const source = { url, path: item.path, importedAt: now };
    if (item.kind === 'pin') {
      const pin = item.entry as PinnedEntry;
      if (replace.has(key)) pinned = pinned.filter((p) => p.name !== pin.name);
      newPins.push({ ...pin, id: crypto.randomUUID(), pinnedAt: now, source, hidden: undefined, reminderAt: undefined });
    } else {
      const action = item.entry as ActionEntry;
      if (replace.has(key)) actions = actions.filter((a) => a.name !== action.name);
      newActions.push({ ...action, id: crypto.randomUUID(), createdAt: now, useCount: 0, lastUsedAt: undefined, source, runConfirmed: false });
    }
  }

  writeSpaceData(targetSpaceId, { pinned: [...newPins, ...pinned], actions: [...newActions, ...actions] });
  if (newPins.length || pinned !== data.pinned) onLocalChange(targetSpaceId, 'pinned', bumpVersion(targetSpaceId, 'pinned'));
  if (newActions.length || actions !== data.actions) onLocalChange(targetSpaceId, 'actions', bumpVersion(targetSpaceId, 'actions'));
  return newPins.length + newActions.length;
}
