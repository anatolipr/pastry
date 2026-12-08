// Spaces: separate sets of clipboard history, pins, actions, placeholder
// history and URL scratchpad (e.g. Personal vs Work). Everything a space owns
// lives in its own folder under userData/spaces/<id>/; app-wide settings
// (shortcuts, theme, history size, ...) live once in userData/settings.json.
//
// Each renderer window reads and writes one space's data. Saves carry the id
// of the space they were loaded from, so a save that arrives late - after a
// switch - still lands in the space it came from.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionEntry, ClipboardEntry, PinnedEntry, Space, SpacesRegistry, UrlListItem } from '../shared-types';

export interface SpaceData {
  history: ClipboardEntry[];
  pinned: PinnedEntry[];
  actions: ActionEntry[];
  placeholderHistory: Record<string, string[]>;
  urlScratchpad: UrlListItem[];
}

/** Keys of the old single pastry-store.json that stay app-wide. */
export const SETTINGS_KEYS = [
  'historySize', 'maxImageSizeMb', 'shortcut', 'actionsShortcut',
  'doubleTapActionsEnabled', 'sequentialPasteShortcut', 'themeMode',
] as const;

export const SPACE_COLORS = ['#69b4ff', '#f0a840', '#5ac88a', '#d070e0', '#e05a5a', '#40c8c8'];

const userData = () => app.getPath('userData');
const registryPath = () => path.join(userData(), 'spaces.json');
const settingsPath = () => path.join(userData(), 'settings.json');
const legacyStorePath = () => path.join(userData(), 'pastry-store.json');
const spaceDir = (id: string) => path.join(userData(), 'spaces', id);
const spaceDataPath = (id: string) => path.join(spaceDir(id), 'store.json');

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

/** Write via a temp file + rename so a crash never leaves half a file. */
export function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf-8');
  fs.renameSync(tmp, file);
}

export function spaceFile(id: string, name: string): string {
  return path.join(spaceDir(id), name);
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

let registry: SpacesRegistry | null = null;

function defaultRegistry(): SpacesRegistry {
  return {
    spaces: [{ id: 'personal', name: 'Personal', color: SPACE_COLORS[0], sync: { mode: 'local' }, mcp: true }],
    activeSpaceId: 'personal',
    routes: [],
  };
}

/** Moves the pre-spaces single store file into the Personal space, once. */
function migrateLegacyStore(): void {
  if (fs.existsSync(registryPath())) return;
  const legacy = readJson<Record<string, unknown> | null>(legacyStorePath(), null);
  writeJson(registryPath(), defaultRegistry());
  if (!legacy) return;
  const settings: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    if (legacy[key] !== undefined) settings[key] = legacy[key];
  }
  writeJson(settingsPath(), settings);
  const data: SpaceData = {
    history: Array.isArray(legacy.history) ? legacy.history as ClipboardEntry[] : [],
    pinned: Array.isArray(legacy.pinned) ? legacy.pinned as PinnedEntry[] : [],
    actions: Array.isArray(legacy.actions) ? legacy.actions as ActionEntry[] : [],
    placeholderHistory: (legacy.placeholderHistory && typeof legacy.placeholderHistory === 'object')
      ? legacy.placeholderHistory as Record<string, string[]> : {},
    urlScratchpad: Array.isArray(legacy.urlScratchpad) ? legacy.urlScratchpad as UrlListItem[] : [],
  };
  writeJson(spaceDataPath('personal'), data);
  // Keep the old file as a backup rather than deleting user data.
  fs.renameSync(legacyStorePath(), `${legacyStorePath()}.pre-spaces.bak`);
}

export function getRegistry(): SpacesRegistry {
  if (!registry) {
    migrateLegacyStore();
    registry = { ...defaultRegistry(), ...readJson<Partial<SpacesRegistry>>(registryPath(), {}) };
    if (!registry.routes) registry.routes = [];
    if (registry.spaces.length === 0) registry = defaultRegistry();
    if (!registry.spaces.some((s) => s.id === registry!.activeSpaceId)) registry.activeSpaceId = registry.spaces[0].id;
  }
  return registry;
}

export function saveRegistry(next: SpacesRegistry): void {
  registry = next;
  writeJson(registryPath(), next);
}

export function getSpace(id: string): Space | undefined {
  return getRegistry().spaces.find((s) => s.id === id);
}

export function activeSpace(): Space {
  const reg = getRegistry();
  return reg.spaces.find((s) => s.id === reg.activeSpaceId) ?? reg.spaces[0];
}

export function newSpaceId(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'space';
  const taken = new Set(getRegistry().spaces.map((s) => s.id));
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** Deletes a space's local folder. Only call after removing it from the registry. */
export function deleteSpaceFiles(id: string): void {
  fs.rmSync(spaceDir(id), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Settings (app-wide)
// ---------------------------------------------------------------------------

export function readSettings(): Record<string, unknown> {
  getRegistry(); // ensures migration ran
  return readJson<Record<string, unknown>>(settingsPath(), {});
}

export function writeSettings(patch: Record<string, unknown>): void {
  writeJson(settingsPath(), { ...readSettings(), ...patch });
}

// ---------------------------------------------------------------------------
// Space data
// ---------------------------------------------------------------------------

export function readSpaceData(id: string): SpaceData {
  const raw = readJson<Partial<SpaceData>>(spaceDataPath(id), {});
  return {
    history: Array.isArray(raw.history) ? raw.history : [],
    pinned: Array.isArray(raw.pinned) ? raw.pinned : [],
    actions: Array.isArray(raw.actions) ? raw.actions : [],
    placeholderHistory: raw.placeholderHistory && typeof raw.placeholderHistory === 'object' ? raw.placeholderHistory : {},
    urlScratchpad: Array.isArray(raw.urlScratchpad) ? raw.urlScratchpad : [],
  };
}

export function writeSpaceData(id: string, patch: Partial<SpaceData>): SpaceData {
  const next = { ...readSpaceData(id), ...patch };
  writeJson(spaceDataPath(id), next);
  return next;
}

// ---------------------------------------------------------------------------
// Versions: bumped only when pins/actions change from OUTSIDE the window that
// owns them (sync pull, import, MCP, copy-to-space). A window's save that
// carries an older version is stale and is ignored for that part.
// ---------------------------------------------------------------------------

export type DataPart = 'pinned' | 'actions';
const versions = new Map<string, number>();

export function getVersion(spaceId: string, part: DataPart): number {
  return versions.get(`${spaceId}:${part}`) ?? 0;
}

export function bumpVersion(spaceId: string, part: DataPart): number {
  const v = getVersion(spaceId, part) + 1;
  versions.set(`${spaceId}:${part}`, v);
  return v;
}

/** Adds a captured clipboard entry to a space that is not on screen. */
export function appendHistoryToSpace(id: string, entry: ClipboardEntry): void {
  const data = readSpaceData(id);
  const limit = Number(readSettings().historySize) || 50;
  const rest = entry.imageDataUrl ? data.history : data.history.filter((e) => e.text !== entry.text);
  writeSpaceData(id, { history: [entry, ...rest].slice(0, limit) });
}
