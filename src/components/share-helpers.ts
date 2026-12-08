import type { ActionEntry, PinnedEntry } from '../shared-types';
import { errorMessage, showToast, spacesRegistry } from '../store/spaces-store';

/** Shares pins/actions as a public link (copied to the clipboard by main). */
export async function shareEntries(pins: PinnedEntry[], actions: ActionEntry[]): Promise<void> {
  try {
    const warnings = await window.pastryAPI.checkShare({ pins, actions });
    if (warnings.length > 0) {
      const ok = await window.pastryAPI.confirm({
        message: 'Share these items anyway?',
        detail: `Anyone with the link can read them.\n\n${warnings.join('\n')}`,
        ok: 'Share',
      });
      if (!ok) return;
    }
    showToast('Creating share link…', 10000);
    await window.pastryAPI.createShare({ spaceId: window.pastryAPI.currentSpaceId(), pins, actions });
    showToast('Share link copied to the clipboard');
  } catch (e) {
    showToast(errorMessage(e), 5000);
  }
}

/** Copies (or moves) entries to another space. Returns true when the copy succeeded. */
export async function transferEntries(
  kind: 'pin' | 'action',
  entries: Array<PinnedEntry | ActionEntry>,
  targetSpaceId: string,
  move: boolean,
): Promise<boolean> {
  const target = spacesRegistry.get().spaces.find((s) => s.id === targetSpaceId);
  try {
    await window.pastryAPI.transferToSpace({ kind, entries, targetSpaceId });
    showToast(`${move ? 'Moved' : 'Copied'} to ${target?.name ?? 'space'}`);
    return true;
  } catch (e) {
    showToast(errorMessage(e), 5000);
    return false;
  }
}
