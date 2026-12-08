import { Signal, Computed } from 'avosignals';
import type { AccountInfo, Space, SpacesRegistry, SyncStatus } from '../shared-types';

export const spacesRegistry = new Signal<SpacesRegistry>({ spaces: [], activeSpaceId: '', routes: [] }, 'spacesRegistry');
export const syncStatuses = new Signal<Record<string, SyncStatus>>({}, 'syncStatuses');
export const accounts = new Signal<AccountInfo[]>([], 'accounts');

/** Whether the Spaces & Sync dialog is open. */
export const isSpacesDialogOpen = new Signal<boolean>(false, 'isSpacesDialogOpen');

/** Shared-items link being previewed in the import dialog (null = closed). */
export const importUrl = new Signal<string | null>(null, 'importUrl');

/** A shared-items link just copied to the clipboard, offered as a chip. */
export const detectedShareUrl = new Signal<string | null>(null, 'detectedShareUrl');

/** Short message shown as a toast (share link copied, errors, ...). */
export const spaceToast = new Signal<string | null>(null, 'spaceToast');

export const currentSpace = new Computed<Space | null>(() => {
  const reg = spacesRegistry.get();
  return reg.spaces.find((s) => s.id === reg.activeSpaceId) ?? null;
}, 'currentSpace');

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(message: string, ms = 2600): void {
  spaceToast.set(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => spaceToast.set(null), ms);
}

export function errorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // ipcRenderer.invoke wraps main-process errors in a long prefix.
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export async function loadSpaces(): Promise<void> {
  spacesRegistry.set(await window.pastryAPI.getSpaces());
  syncStatuses.set(await window.pastryAPI.getSyncStatus());
}

export async function loadAccounts(): Promise<void> {
  accounts.set(await window.pastryAPI.listAccounts());
}

export function initSpacesStore(): void {
  void loadSpaces();
  void loadAccounts();
  window.pastryAPI.onSpacesChanged((reg) => spacesRegistry.set(reg));
  window.pastryAPI.onSyncStatus(({ spaceId, status }) => {
    syncStatuses.set({ ...syncStatuses.get(), [spaceId]: status });
  });
}

export function switchSpace(id: string): void {
  void window.pastryAPI.switchSpace(id);
}

/** Cmd+1..9 inside a Pastry window switches to the n-th space. */
export function handleSpaceShortcut(e: KeyboardEvent): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return false;
  const n = Number(e.key);
  if (!Number.isInteger(n) || n < 1 || n > 9) return false;
  const space = spacesRegistry.get().spaces[n - 1];
  if (!space) return false;
  e.preventDefault();
  switchSpace(space.id);
  return true;
}
