export interface ClipboardPayload {
  text: string;
  imageDataUrl?: string;
  htmlContent?: string;
}

import type {
  AccountInfo, ActionEntry, ImportPreview, PinnedEntry, SharedLinkInfo, Space, SpaceRoute, SpacesRegistry, SyncStatus,
} from './shared-types';

export interface DataChange {
  spaceId: string;
  part: 'pinned' | 'actions';
  version: number;
}

export type ItemMenuCommand = { cmd: 'edit' | 'share' } | { cmd: 'copy' | 'move'; spaceId: string };

export interface PastryAPI {
  // Spaces
  getSpaces: () => Promise<SpacesRegistry>;
  switchSpace: (id: string) => Promise<void>;
  upsertSpace: (space: Partial<Space> & { name: string }) => Promise<Space>;
  deleteSpace: (id: string) => Promise<void>;
  setSpaceRoutes: (routes: SpaceRoute[]) => Promise<void>;
  transferToSpace: (msg: { kind: 'pin' | 'action'; entries: Array<PinnedEntry | ActionEntry>; targetSpaceId: string }) => Promise<number>;
  onSpacesChanged: (cb: (reg: SpacesRegistry) => void) => () => void;
  onSpaceFlush: (cb: () => void) => () => void;
  /** Pins or actions of this window's space changed outside it (sync, import, MCP). */
  onDataChanged: (cb: (change: DataChange) => void) => () => void;
  currentSpaceId: () => string;
  // folderfoo accounts + sync
  listAccounts: () => Promise<AccountInfo[]>;
  loginAccount: (msg: { host: string; username: string; password: string }) => Promise<AccountInfo>;
  logoutAccount: (id: string) => Promise<void>;
  removeAccount: (id: string) => Promise<void>;
  listTeams: (accountId: string) => Promise<Array<{ slug: string; name?: string; role?: string }>>;
  getSyncStatus: () => Promise<Record<string, SyncStatus>>;
  syncNow: (spaceId: string) => Promise<void>;
  onSyncStatus: (cb: (msg: { spaceId: string; status: SyncStatus }) => void) => () => void;
  // Sharing
  checkShare: (items: { pins: PinnedEntry[]; actions: ActionEntry[] }) => Promise<string[]>;
  createShare: (msg: { spaceId: string; pins: PinnedEntry[]; actions: ActionEntry[] }) => Promise<SharedLinkInfo>;
  listSharedLinks: () => Promise<SharedLinkInfo[]>;
  revokeSharedLink: (id: string) => Promise<void>;
  previewImport: (msg: { url: string; spaceId: string }) => Promise<ImportPreview>;
  runImport: (msg: { url: string; spaceId: string; keys: string[]; replaceKeys: string[] }) => Promise<number>;
  onImportOpen: (cb: (msg: { url: string }) => void) => () => void;
  onShareLinkDetected: (cb: (msg: { url: string }) => void) => () => void;
  // Native UI
  confirm: (msg: { message: string; detail?: string; ok?: string }) => Promise<boolean>;
  showItemMenu: (msg: { kind: 'pin' | 'action' }) => Promise<ItemMenuCommand | null>;
  // MCP
  mcpListActions: () => Promise<ActionEntry[]>;
  mcpCreateAction: (input: Partial<ActionEntry> & { app?: string }) => Promise<ActionEntry>;

  setMaxImageSizeMb: (mb: number) => void;
  readClipboardText: () => Promise<string>;
  writeClipboard: (text: string) => void;
  writeRichClipboard: (payload: { text: string; htmlContent: string }) => void;
  writeImageClipboard: (dataUrl: string) => void;
  pasteItem: (payload: ClipboardPayload) => void;
  pasteItemKeepOpen: (payload: ClipboardPayload) => void;
  onClipboardChange: (callback: (payload: ClipboardPayload) => void) => () => void;
  loadStore: () => Promise<PastryStore | null>;
  saveStore: (data: PastryStore) => void;
  hideWindow: () => void;
  registerShortcut: (shortcut: string) => Promise<boolean>;
  registerActionsShortcut: (shortcut: string) => Promise<boolean>;
  setDoubleTapActionsEnabled: (enabled: boolean) => void;
  exportPins: (data: unknown) => Promise<boolean>;
  importPins: () => Promise<unknown>;
  notifyHistoryDeleted: (payload: ClipboardPayload) => void;
  openImagePreview: (dataUrl: string, title: string) => void;
  onImagePreviewData: (callback: (payload: { dataUrl: string; title: string }) => void) => () => void;
  setReminder: (data: { pinId: string; label: string; reminderAt: number }) => void;
  cancelReminder: (pinId: string) => void;
  onReminderData: (callback: (payload: { label: string; pinId: string }) => void) => () => void;
  snoozeReminder: (data: { pinId: string; label: string; snoozeMs: number }) => void;
  onReminderSnoozed: (callback: (payload: { pinId: string; reminderAt: number }) => void) => () => void;
  onWindowShown: (callback: () => void) => () => void;
  notifyHistoryFull: (historySize: number) => void;
  onHistoryFullData: (callback: (payload: { historySize: number }) => void) => () => void;
  requestClearHistory: () => void;
  onClearHistoryRequest: (callback: () => void) => () => void;
  loadActions: () => Promise<import('./shared-types').ActionEntry[]>;
  saveActions: (actions: import('./shared-types').ActionEntry[]) => void;
  runTerminalAction: (payload: { command: string; workingDirectory: string }) => void;
  runUrlAction: (payload: { url: string }) => void;
  runAppAction: (payload: { appPath: string }) => void;
  pickApp: () => Promise<string | null>;
  runFormAction: (payload: { url: string; steps: import('./shared-types').FormStep[] }) => void;
  hideActionsWindow: () => void;
  onActionsWindowShown: (callback: () => void) => () => void;
  completeFormAction: () => void;
  cancelFormAction: () => void;
  runTextAction: (payload: { text: string; copyToClipboard?: boolean }) => void;
  loadPlaceholderHistory: () => Promise<Record<string, string[]>>;
  savePlaceholderHistory: (history: Record<string, string[]>) => void;
  loadUrlScratchpad: () => Promise<import('./shared-types').UrlListItem[]>;
  saveUrlScratchpad: (items: import('./shared-types').UrlListItem[]) => void;
}

export interface PastryStore {
  history: import('./shared-types').ClipboardEntry[];
  pinned: import('./shared-types').PinnedEntry[];
  historySize: number;
  maxImageSizeMb?: number;
  shortcut?: string;
  actionsShortcut?: string;
  doubleTapActionsEnabled?: boolean;
  sequentialPasteShortcut?: string;
  themeMode?: string;
  actions?: import('./shared-types').ActionEntry[];
  placeholderHistory?: Record<string, string[]>;
  urlScratchpad?: import('./shared-types').UrlListItem[];
}

declare global {
  interface Window {
    pastryAPI: PastryAPI;
  }
}
