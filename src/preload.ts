import { contextBridge, ipcRenderer } from 'electron';
import type { PastryAPI, DataChange } from './window';

// The space this window loaded, and the pins/actions versions it loaded at.
// Every save carries them (see main.ts "Persistence"), so main can route a
// late save to the right space and drop a stale one.
const bound = { spaceId: '', pinned: 0, actions: 0 };

ipcRenderer.on('data:changed', (_event, change: DataChange) => {
  if (change.spaceId === bound.spaceId) bound[change.part] = change.version;
});

function listen<T>(channel: string, callback: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: PastryAPI = {
  setMaxImageSizeMb(mb: number): void {
    ipcRenderer.send('settings:max-image-size-mb', mb);
  },

  readClipboardText(): Promise<string> {
    return ipcRenderer.invoke('clipboard:read-text');
  },

  writeClipboard(text: string): void {
    ipcRenderer.send('clipboard:write', text);
  },

  writeRichClipboard(payload: { text: string; htmlContent: string }): void {
    ipcRenderer.send('clipboard:write-rich', payload);
  },

  writeImageClipboard(dataUrl: string): void {
    ipcRenderer.send('clipboard:write-image', dataUrl);
  },

  pasteItem(payload): void {
    ipcRenderer.send('clipboard:paste', payload);
  },

  pasteItemKeepOpen(payload): void {
    ipcRenderer.send('clipboard:paste-keep-open', payload);
  },

  onClipboardChange(callback) {
    const handler = (_event: Electron.IpcRendererEvent, payload: { text: string; imageDataUrl?: string; htmlContent?: string }) =>
      callback(payload);
    ipcRenderer.on('clipboard:change', handler);
    return () => ipcRenderer.removeListener('clipboard:change', handler);
  },

  async loadStore() {
    const res = await ipcRenderer.invoke('store:load');
    bound.spaceId = res.spaceId;
    bound.pinned = res.version;
    return res.data;
  },

  saveStore(data) {
    if (!bound.spaceId) return;
    ipcRenderer.send('store:save', { data, spaceId: bound.spaceId, version: bound.pinned });
  },

  hideWindow() {
    ipcRenderer.send('window:hide');
  },

  registerShortcut(shortcut: string): Promise<boolean> {
    return ipcRenderer.invoke('shortcut:register', shortcut);
  },

  registerActionsShortcut(shortcut: string): Promise<boolean> {
    return ipcRenderer.invoke('actions-shortcut:register', shortcut);
  },

  setDoubleTapActionsEnabled(enabled: boolean): void {
    ipcRenderer.send('settings:double-tap-actions-enabled', enabled);
  },

  exportPins(data: unknown): Promise<boolean> {
    return ipcRenderer.invoke('pins:export', data);
  },

  importPins(): Promise<unknown> {
    return ipcRenderer.invoke('pins:import');
  },

  notifyHistoryDeleted(payload): void {
    ipcRenderer.send('clipboard:history-deleted', payload);
  },

  openImagePreview(dataUrl: string, title: string): void {
    ipcRenderer.send('image-preview:open', { dataUrl, title });
  },

  onImagePreviewData(callback) {
    const handler = (_event: Electron.IpcRendererEvent, payload: { dataUrl: string; title: string }) =>
      callback(payload);
    ipcRenderer.once('image-preview:data', handler);
    return () => ipcRenderer.removeListener('image-preview:data', handler);
  },

  setReminder(data: { pinId: string; label: string; reminderAt: number }): void {
    ipcRenderer.send('reminder:set', data);
  },

  cancelReminder(pinId: string): void {
    ipcRenderer.send('reminder:cancel', pinId);
  },

  onReminderData(callback) {
    const handler = (_event: Electron.IpcRendererEvent, payload: { label: string; pinId: string }) =>
      callback(payload);
    ipcRenderer.once('reminder:data', handler);
    return () => ipcRenderer.removeListener('reminder:data', handler);
  },

  onWindowShown(callback) {
    const handler = () => callback();
    ipcRenderer.on('window:shown', handler);
    return () => ipcRenderer.removeListener('window:shown', handler);
  },

  snoozeReminder(data: { pinId: string; label: string; snoozeMs: number }): void {
    ipcRenderer.send('reminder:snooze', data);
  },

  notifyHistoryFull(historySize: number): void {
    ipcRenderer.send('history:full', historySize);
  },

  onHistoryFullData(callback) {
    const handler = (_event: Electron.IpcRendererEvent, payload: { historySize: number }) =>
      callback(payload);
    ipcRenderer.once('history-full:data', handler);
    return () => ipcRenderer.removeListener('history-full:data', handler);
  },

  requestClearHistory(): void {
    ipcRenderer.send('history:clear-request');
  },

  onClearHistoryRequest(callback) {
    const handler = () => callback();
    ipcRenderer.on('history:clear', handler);
    return () => ipcRenderer.removeListener('history:clear', handler);
  },

  onReminderSnoozed(callback) {
    const handler = (_event: Electron.IpcRendererEvent, payload: { pinId: string; reminderAt: number }) =>
      callback(payload);
    ipcRenderer.on('reminder:snoozed', handler);
    return () => ipcRenderer.removeListener('reminder:snoozed', handler);
  },

  async loadActions() {
    const res = await ipcRenderer.invoke('actions:load');
    bound.spaceId = res.spaceId;
    bound.actions = res.version;
    return res.actions;
  },

  saveActions(actions) {
    if (!bound.spaceId) return;
    ipcRenderer.send('actions:save', { actions, spaceId: bound.spaceId, version: bound.actions });
  },

  loadPlaceholderHistory() {
    return ipcRenderer.invoke('placeholder-history:load');
  },

  savePlaceholderHistory(history) {
    if (bound.spaceId) ipcRenderer.send('placeholder-history:save', { history, spaceId: bound.spaceId });
  },

  loadUrlScratchpad() {
    return ipcRenderer.invoke('url-scratchpad:load');
  },

  saveUrlScratchpad(items) {
    if (bound.spaceId) ipcRenderer.send('url-scratchpad:save', { items, spaceId: bound.spaceId });
  },

  runTerminalAction(payload) {
    ipcRenderer.send('action:run-terminal', payload);
  },

  runUrlAction(payload) {
    ipcRenderer.send('action:run-url', payload);
  },

  runAppAction(payload) {
    ipcRenderer.send('action:run-app', payload);
  },

  pickApp() {
    return ipcRenderer.invoke('action:pick-app');
  },

  runFormAction(payload) {
    ipcRenderer.send('action:run-form', payload);
  },

  runTextAction(payload) {
    ipcRenderer.send('action:run-text', payload);
  },

  completeFormAction() {
    ipcRenderer.send('action:form-complete');
  },

  cancelFormAction() {
    ipcRenderer.send('action:form-cancel');
  },

  hideActionsWindow() {
    ipcRenderer.send('actions-window:hide');
  },

  onActionsWindowShown(callback) {
    const handler = () => callback();
    ipcRenderer.on('actions-window:shown', handler);
    return () => ipcRenderer.removeListener('actions-window:shown', handler);
  },

  // Spaces
  getSpaces: () => ipcRenderer.invoke('spaces:get'),
  switchSpace: (id: string) => ipcRenderer.invoke('spaces:switch', id),
  upsertSpace: (space: unknown) => ipcRenderer.invoke('spaces:upsert', space),
  deleteSpace: (id: string) => ipcRenderer.invoke('spaces:delete', id),
  setSpaceRoutes: (routes: unknown) => ipcRenderer.invoke('spaces:set-routes', routes),
  transferToSpace: (msg: unknown) => ipcRenderer.invoke('space:transfer', msg),
  onSpacesChanged: (cb) => listen('spaces:changed', cb),
  onSpaceFlush: (cb: () => void) => listen('space:flush', cb),
  onDataChanged: (cb) => listen<DataChange>('data:changed', (c) => {
    if (c.spaceId === bound.spaceId) cb(c);
  }),
  // folderfoo
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  loginAccount: (msg: unknown) => ipcRenderer.invoke('accounts:login', msg),
  logoutAccount: (id: string) => ipcRenderer.invoke('accounts:logout', id),
  removeAccount: (id: string) => ipcRenderer.invoke('accounts:remove', id),
  listTeams: (id: string) => ipcRenderer.invoke('accounts:teams', id),
  getSyncStatus: () => ipcRenderer.invoke('sync:status'),
  syncNow: (spaceId: string) => ipcRenderer.invoke('sync:now', spaceId),
  onSyncStatus: (cb) => listen('sync:status', cb),
  // Sharing
  checkShare: (items: unknown) => ipcRenderer.invoke('share:check', items),
  createShare: (msg: unknown) => ipcRenderer.invoke('share:create', msg),
  listSharedLinks: () => ipcRenderer.invoke('share:list'),
  revokeSharedLink: (id: string) => ipcRenderer.invoke('share:revoke', id),
  previewImport: (msg: unknown) => ipcRenderer.invoke('import:preview', msg),
  runImport: (msg: unknown) => ipcRenderer.invoke('import:run', msg),
  onImportOpen: (cb: (msg: { url: string }) => void) => listen('import:open', cb),
  onShareLinkDetected: (cb: (msg: { url: string }) => void) => listen('share-link:detected', cb),
  // Native UI
  confirm: (msg: unknown) => ipcRenderer.invoke('dialog:confirm', msg),
  showItemMenu: (msg: unknown) => ipcRenderer.invoke('menu:item', msg),
  // MCP
  mcpListActions: () => ipcRenderer.invoke('mcp:actions'),
  mcpCreateAction: (input: unknown) => ipcRenderer.invoke('mcp:action-create', input),
  currentSpaceId: () => bound.spaceId,
};

contextBridge.exposeInMainWorld('pastryAPI', api);
