export interface ClipboardEntry {
  id: string;
  text: string;
  timestamp: number;
  imageDataUrl?: string; // set when a image was copied; text is empty in that case
  htmlContent?: string;  // set when rich-text HTML was available at copy time
  pastedAt?: number;     // UTC ms timestamp of most recent paste
}

export interface PinnedEntry {
  id: string;
  text: string;
  name: string;
  pinnedAt: number;
  imageDataUrl?: string;
  htmlContent?: string;
  tags?: string[];
  reminderAt?: number; // UTC ms timestamp for scheduled reminder
  hidden?: boolean;    // when true, content is masked in the list view
  pastedAt?: number;   // UTC ms timestamp of most recent paste
  source?: ItemSource; // set when imported from a shared link
}

export type ActionKind = 'terminal' | 'url' | 'form' | 'text' | 'app';

export interface UrlListItem {
  id: string;
  url: string;
  label?: string;
  addedAt: number;
}

export interface FormStep {
  value: string;
  then: 'tab' | 'enter' | 'none';
  // When false, skip the "waiting for page to load" popup after this step and
  // continue automatically after a short delay. Defaults to true (show the popup).
  waitForLoad?: boolean;
}

export interface ActionEntry {
  id: string;
  name: string;
  kind: ActionKind;
  createdAt: number;
  tags?: string[];
  lastUsedAt?: number;
  useCount?: number;
  // 'terminal'
  command?: string;
  workingDirectory?: string;
  // 'url' and 'form'
  url?: string;
  // 'form' only
  steps?: FormStep[];
  // 'text' only — the reusable template body, may contain ::placeholder:: tokens
  text?: string;
  // 'text' only — when true, copy the resolved text to the clipboard instead of
  // typing it into the frontmost app. Defaults to false (insert/type).
  copyToClipboard?: boolean;
  // Curated default values for this action's ::placeholder:: tokens, keyed by
  // placeholder name — e.g. { env: ['stage.example.com', 'prod.example.com'] }.
  // Shown ahead of (and separately from) the global cross-action typed-value
  // history in the placeholder-fill dialog.
  paramOptions?: Record<string, string[]>;
  // 'app' only — absolute path to the .app bundle to launch
  appPath?: string;
  // Set when imported from a shared link. Terminal and form actions with a
  // source ask for confirmation on their first run, then set runConfirmed.
  source?: ItemSource;
  runConfirmed?: boolean;
}

// ---------------------------------------------------------------------------
// Spaces, folderfoo accounts, sync and sharing
// ---------------------------------------------------------------------------

/** Where an imported pin or action came from (a folderfoo public link). */
export interface ItemSource {
  url: string;
  path: string;
  importedAt: number;
}

export type SpaceSync =
  | { mode: 'local' }
  | { mode: 'account'; accountId: string; folder: string }
  | { mode: 'team'; accountId: string; team: string };

export interface SyncParts {
  pins?: boolean;
  actions?: boolean;
}

/** Whether a space syncs this kind of item (pins default on, actions default off). */
export function syncsPart(space: { syncParts?: SyncParts }, part: keyof SyncParts): boolean {
  return space.syncParts?.[part] ?? part === 'pins';
}

export interface Space {
  id: string;
  name: string;
  color: string;
  sync: SpaceSync;
  /** What to sync when sync is on. Missing fields use defaults: pins on, actions off. */
  syncParts?: SyncParts;
  /** Allow MCP tools while this space is active. */
  mcp: boolean;
}

/** Auto-route rule: clipboard copied while `app` is frontmost goes to `spaceId`. */
export interface SpaceRoute {
  app: string;
  spaceId: string;
}

export interface SpacesRegistry {
  spaces: Space[];
  activeSpaceId: string;
  routes: SpaceRoute[];
}

/** A folderfoo account as the renderer sees it (never includes the token). */
export interface AccountInfo {
  id: string;
  host: string;
  username: string;
  fullname?: string;
  loggedIn: boolean;
}

export interface SyncStatus {
  state: 'off' | 'idle' | 'syncing' | 'error';
  lastSyncAt?: number;
  error?: string;
  readOnly?: boolean;
}

export interface SharedLinkInfo {
  id: string;
  url: string;
  /** What was shared, e.g. "Deploy staging + 2 more". */
  label: string;
  /** Snapshot folder in the sharer's folderfoo storage. */
  folder: string;
  expiresAt?: string;
  accountId: string;
}

/** One item offered by a shared link, shown in the import preview. */
export interface ImportCandidate {
  key: string;
  kind: 'pin' | 'action';
  path: string;
  entry: PinnedEntry | ActionEntry;
  /** 'identical' (skip), 'name' (same name, different content) or 'none'. */
  conflict: 'identical' | 'name' | 'none';
}

export interface ImportPreview {
  url: string;
  items: ImportCandidate[];
}
