// Two-way sync of a space's pins and actions with folderfoo.
//
// Local JSON stays the source of truth: the app works offline, and a sync
// cycle reconciles it with the remote folder. One file per item:
//   account space: <me>/pastry/<folder>/pins/pin_<id>, .../actions/action_<id>
//   team space:    @<team>/pastry/pins/..., @<team>/pastry/actions/...
//
// Per item, the last synced state (content hash + remote mtime) is kept in
// spaces/<id>/sync.json. Comparing local and remote against it tells which
// side changed; when both changed, the local copy wins. An item that
// disappears on one side after it was synced is deleted on the other.
//
// Never synced: clipboard history, hidden pins, image-only pins, and local
// usage fields (useCount, lastUsedAt, pastedAt, reminderAt, runConfirmed).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncsPart, type ActionEntry, type PinnedEntry, type Space, type SyncStatus } from '../shared-types';
import { getSpace, getRegistry, readSpaceData, writeSpaceData, spaceFile, writeJson, bumpVersion, type DataPart } from './spaces';
import { HttpError, getAccount, listFolder, readFile, saveFile, trashFile } from './folderfoo';

type Kind = 'pin' | 'action';
type Entry = PinnedEntry | ActionEntry;

interface ItemState { hash: string; mtime: string }
interface SyncState { items: Record<string, ItemState>; readOnly?: boolean }

export interface RemoteItem {
  v: 1;
  type: 'pastry.pin' | 'pastry.action';
  entry: Entry;
  updatedAt: number;
}

export interface SyncHooks {
  onLocalChange: (spaceId: string, part: DataPart, version: number) => void;
  onStatus: (spaceId: string, status: SyncStatus) => void;
}

let hooks: SyncHooks = { onLocalChange: () => undefined, onStatus: () => undefined };
export function setSyncHooks(h: SyncHooks): void {
  hooks = h;
}

// ---------------------------------------------------------------------------
// Item helpers (also used by sharing)
// ---------------------------------------------------------------------------

export function remoteName(kind: Kind, id: string): string {
  return `${kind}_${id.replace(/[^0-9a-zA-Z]/g, '')}`;
}

/** The part of an entry that travels: no local-only fields, stable key order. */
export function portableEntry(kind: Kind, entry: Entry): Entry {
  const copy: Record<string, unknown> = { ...entry };
  if (kind === 'pin') {
    delete copy.pastedAt; delete copy.reminderAt; delete copy.imageDataUrl; delete copy.hidden;
  } else {
    delete copy.useCount; delete copy.lastUsedAt; delete copy.runConfirmed;
  }
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(copy).sort()) if (copy[k] !== undefined) sorted[k] = copy[k];
  return sorted as unknown as Entry;
}

export function isSyncable(kind: Kind, entry: Entry): boolean {
  if (kind === 'action') return true;
  const pin = entry as PinnedEntry;
  return !pin.hidden && !(pin.imageDataUrl && !pin.text);
}

function hashOf(kind: Kind, entry: Entry): string {
  return crypto.createHash('sha1').update(JSON.stringify(portableEntry(kind, entry))).digest('hex');
}

export function toRemote(kind: Kind, entry: Entry): RemoteItem {
  return { v: 1, type: kind === 'pin' ? 'pastry.pin' : 'pastry.action', entry: portableEntry(kind, entry), updatedAt: Date.now() };
}

/** Validates a downloaded item. Returns null for anything that is not a Pastry item. */
export function parseRemote(raw: unknown): { kind: Kind; entry: Entry } | null {
  const obj = (typeof raw === 'string' ? safeParse(raw) : raw) as Partial<RemoteItem> | null;
  if (!obj || typeof obj !== 'object' || !obj.entry || typeof obj.entry !== 'object') return null;
  const e = obj.entry as unknown as Record<string, unknown>;
  if (typeof e.id !== 'string' || typeof e.name !== 'string') return null;
  if (obj.type === 'pastry.pin' && typeof e.text === 'string') return { kind: 'pin', entry: obj.entry };
  if (obj.type === 'pastry.action' && ['terminal', 'url', 'form', 'text', 'app'].includes(e.kind as string)) {
    return { kind: 'action', entry: obj.entry };
  }
  return null;
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

/** Where a space's items live remotely. */
export function remoteBase(space: Space): { accountId: string; owner: string | undefined; base: string } | null {
  if (space.sync.mode === 'account') {
    const folder = space.sync.folder.replace(/[^0-9a-zA-Z_-]/g, '-') || space.id;
    return { accountId: space.sync.accountId, owner: undefined, base: `pastry/${folder}` };
  }
  if (space.sync.mode === 'team') {
    return { accountId: space.sync.accountId, owner: `@${space.sync.team.replace(/^@/, '')}`, base: 'pastry' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// State + status
// ---------------------------------------------------------------------------

function readState(spaceId: string): SyncState {
  try {
    const s = JSON.parse(fs.readFileSync(spaceFile(spaceId, 'sync.json'), 'utf-8')) as SyncState;
    return { items: s.items ?? {}, readOnly: s.readOnly };
  } catch {
    return { items: {} };
  }
}

function writeState(spaceId: string, state: SyncState): void {
  writeJson(spaceFile(spaceId, 'sync.json'), state);
}

/** Forget sync state, e.g. after a space's sync target changes. */
export function resetSyncState(spaceId: string): void {
  fs.rmSync(spaceFile(spaceId, 'sync.json'), { force: true });
}

const statuses = new Map<string, SyncStatus>();

export function getStatus(spaceId: string): SyncStatus {
  const space = getSpace(spaceId);
  if (!space || space.sync.mode === 'local') return { state: 'off' };
  return statuses.get(spaceId) ?? { state: 'idle' };
}

function setStatus(spaceId: string, patch: Partial<SyncStatus>): void {
  const next = { ...getStatus(spaceId), ...patch } as SyncStatus;
  statuses.set(spaceId, next);
  hooks.onStatus(spaceId, next);
}

// ---------------------------------------------------------------------------
// Scheduling: one cycle at a time per space; requests during a cycle queue
// exactly one more.
// ---------------------------------------------------------------------------

const running = new Map<string, Promise<void>>();
const queued = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleSync(spaceId: string, delayMs = 3000): void {
  const space = getSpace(spaceId);
  if (!space || space.sync.mode === 'local') return;
  clearTimeout(timers.get(spaceId));
  timers.set(spaceId, setTimeout(() => { timers.delete(spaceId); void syncNow(spaceId); }, delayMs));
}

export function scheduleAll(delayMs = 1000): void {
  for (const s of getRegistry().spaces) scheduleSync(s.id, delayMs);
}

export function syncNow(spaceId: string): Promise<void> {
  const current = running.get(spaceId);
  if (current) {
    queued.add(spaceId);
    return current;
  }
  const run = syncSpace(spaceId).finally(() => {
    running.delete(spaceId);
    if (queued.delete(spaceId)) void syncNow(spaceId);
  });
  running.set(spaceId, run);
  return run;
}

// ---------------------------------------------------------------------------
// One sync cycle
// ---------------------------------------------------------------------------

async function syncSpace(spaceId: string): Promise<void> {
  const space = getSpace(spaceId);
  if (!space) return;
  const where = remoteBase(space);
  if (!where) { setStatus(spaceId, { state: 'off' }); return; }
  const account = getAccount(where.accountId);
  if (!account?.loggedIn) {
    setStatus(spaceId, { state: 'error', error: account ? `Log in to ${account.host} as ${account.username}` : 'No folderfoo account set for this space' });
    return;
  }
  setStatus(spaceId, { state: 'syncing', error: undefined });
  try {
    const state = readState(spaceId);
    for (const kind of ['pin', 'action'] as Kind[]) {
      if (syncsPart(space, kind === 'pin' ? 'pins' : 'actions')) {
        await syncKind(spaceId, kind, where, state);
      } else {
        // Not synced: leave both sides alone and forget the baseline, so
        // turning it back on merges like a first sync instead of treating
        // everything changed in the meantime as a deletion.
        for (const name of Object.keys(state.items)) if (name.startsWith(`${kind}_`)) delete state.items[name];
      }
    }
    writeState(spaceId, state);
    setStatus(spaceId, { state: 'idle', lastSyncAt: Date.now(), readOnly: state.readOnly, error: undefined });
  } catch (e) {
    setStatus(spaceId, { state: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

async function syncKind(
  spaceId: string,
  kind: Kind,
  where: { accountId: string; owner: string | undefined; base: string },
  state: SyncState,
): Promise<void> {
  const folder = `${where.base}/${kind}s`;
  const prefix = `${kind}_`;
  const part: DataPart = kind === 'pin' ? 'pinned' : 'actions';

  const remote = new Map((await listFolder(where.accountId, where.owner, folder))
    .filter((f) => f.name.startsWith(prefix))
    .map((f) => [f.name, f.modifiedAt]));

  const localList = (part === 'pinned' ? readSpaceData(spaceId).pinned : readSpaceData(spaceId).actions) as Entry[];
  const localByName = new Map(localList.map((e) => [remoteName(kind, e.id), e]));
  const syncable = new Map([...localByName].filter(([, e]) => isSyncable(kind, e)));

  const names = new Set<string>([
    ...syncable.keys(),
    ...remote.keys(),
    ...Object.keys(state.items).filter((n) => n.startsWith(prefix)),
  ]);

  const upserts = new Map<string, Entry>(); // by local id
  const deletes = new Set<string>(); // local ids
  const pushed: string[] = [];

  const push = async (name: string, entry: Entry): Promise<boolean> => {
    if (state.readOnly) return false;
    try {
      await saveFile(where.accountId, where.owner, folder, name, toRemote(kind, entry));
      state.items[name] = { hash: hashOf(kind, entry), mtime: '' };
      pushed.push(name);
      return true;
    } catch (e) {
      if (e instanceof HttpError && e.status === 403) {
        state.readOnly = true;
        return false;
      }
      throw e;
    }
  };

  const pull = async (name: string, mtime: string): Promise<void> => {
    const parsed = parseRemote(await readFile(where.accountId, where.owner, folder, name));
    if (!parsed || parsed.kind !== kind) return;
    const local = localByName.get(name);
    // Keep the local-only fields of an existing copy (usage, reminders).
    const merged = { ...(local ?? {}), ...parsed.entry, id: local?.id ?? parsed.entry.id } as Entry;
    upserts.set(merged.id, merged);
    state.items[name] = { hash: hashOf(kind, merged), mtime };
  };

  for (const name of names) {
    const L = syncable.get(name);
    const R = remote.get(name);
    const S = state.items[name];

    if (L && R === undefined) {
      if (S) { deletes.add(L.id); delete state.items[name]; } // deleted remotely
      else await push(name, L); // new locally
    } else if (!L && R !== undefined) {
      if (localByName.has(name)) {
        // Exists locally but must not sync (now hidden / image-only): take it off the server.
        if (S && !state.readOnly) await trashFile(where.accountId, where.owner, folder, name);
        delete state.items[name];
      } else if (S && !state.readOnly) {
        await trashFile(where.accountId, where.owner, folder, name); // deleted locally
        delete state.items[name];
      } else {
        await pull(name, R); // new remotely (or read-only: restore)
      }
    } else if (L && R !== undefined) {
      const localChanged = !S || hashOf(kind, L) !== S.hash;
      const remoteChanged = !S || R !== S.mtime;
      if (!localChanged && !remoteChanged) continue;
      if (remoteChanged && (!localChanged || state.readOnly)) {
        await pull(name, R);
      } else if (!(await push(name, L))) {
        await pull(name, R); // read-only: remote wins
      }
    } else {
      delete state.items[name];
    }
  }

  // Record the server's mtime for what was just written.
  if (pushed.length > 0) {
    const after = new Map((await listFolder(where.accountId, where.owner, folder)).map((f) => [f.name, f.modifiedAt]));
    for (const name of pushed) {
      const m = after.get(name);
      if (m && state.items[name]) state.items[name].mtime = m;
    }
  }

  if (upserts.size === 0 && deletes.size === 0) return;

  // Apply to a fresh read, so a window save that landed meanwhile is kept.
  const fresh = (part === 'pinned' ? readSpaceData(spaceId).pinned : readSpaceData(spaceId).actions) as Entry[];
  const seen = new Set<string>();
  let next = fresh
    .filter((e) => !deletes.has(e.id))
    .map((e) => {
      seen.add(e.id);
      return upserts.get(e.id) ?? e;
    });
  const added = [...upserts.values()].filter((e) => !seen.has(e.id));
  next = [...added, ...next];
  writeSpaceData(spaceId, part === 'pinned' ? { pinned: next as PinnedEntry[] } : { actions: next as ActionEntry[] });
  hooks.onLocalChange(spaceId, part, bumpVersion(spaceId, part));
}
