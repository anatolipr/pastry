import { LitElement, html, css } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { SignalWatcher } from 'avosignals';
import type { ActionEntry, ImportCandidate, PinnedEntry } from '../shared-types';
import { errorMessage, importUrl, showToast, spacesRegistry } from '../store/spaces-store';
import { dialogStyles } from './dialog-styles';

/** Preview of a shared-items link: tick what to import, into which space. */
@customElement('import-dialog')
export class ImportDialog extends LitElement {
  private watcher = new SignalWatcher(this);

  @state() private _items: ImportCandidate[] = [];
  @state() private _selected = new Set<string>();
  @state() private _replace = new Set<string>();
  @state() private _spaceId = '';
  @state() private _loading = true;
  @state() private _error = '';
  private _url = '';

  static styles = [dialogStyles, css`
    .dialog { width: 520px; height: 500px; }
    .item { display: flex; gap: 8px; align-items: flex-start; }
    .item input[type=checkbox] { margin-top: 3px; }
    .item-body { flex: 1; min-width: 0; }
    .item-head { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .kind { text-transform: uppercase; font-size: 9px; letter-spacing: 0.06em; }
    .conflict { font-size: 11px; color: var(--text-muted); margin-top: 4px; display: flex; gap: 6px; align-items: center; }
    .url { font-size: 11px; color: var(--text-muted); word-break: break-all; margin-bottom: 8px; }
  `];

  connectedCallback(): void {
    super.connectedCallback();
    this._url = importUrl.get() ?? '';
    this._spaceId = spacesRegistry.get().activeSpaceId;
    void this._load();
  }

  private async _load(): Promise<void> {
    this._loading = true;
    this._error = '';
    try {
      const preview = await window.pastryAPI.previewImport({ url: this._url, spaceId: this._spaceId });
      this._items = preview.items;
      this._selected = new Set(preview.items.filter((i) => i.conflict !== 'identical').map((i) => i.key));
      this._replace = new Set();
    } catch (e) {
      this._error = errorMessage(e);
      this._items = [];
    } finally {
      this._loading = false;
    }
  }

  private _toggle(set: 'selected' | 'replace', key: string): void {
    const next = new Set(set === 'selected' ? this._selected : this._replace);
    if (next.has(key)) next.delete(key); else next.add(key);
    if (set === 'selected') this._selected = next; else this._replace = next;
  }

  private async _import(): Promise<void> {
    try {
      const n = await window.pastryAPI.runImport({
        url: this._url,
        spaceId: this._spaceId,
        keys: [...this._selected],
        replaceKeys: [...this._replace].filter((k) => this._selected.has(k)),
      });
      const space = spacesRegistry.get().spaces.find((s) => s.id === this._spaceId);
      showToast(`Imported ${n} item${n === 1 ? '' : 's'} into ${space?.name ?? 'space'}`);
      importUrl.set(null);
    } catch (e) {
      this._error = errorMessage(e);
    }
  }

  private _detail(item: ImportCandidate) {
    if (item.kind === 'pin') {
      return html`<pre>${(item.entry as PinnedEntry).text}</pre>`;
    }
    const a = item.entry as ActionEntry;
    switch (a.kind) {
      case 'terminal':
        return html`<pre>${a.workingDirectory ? `cd ${a.workingDirectory}\n` : ''}${a.command}</pre>`;
      case 'url':
        return html`<pre>${a.url}</pre>`;
      case 'form':
        return html`<pre>${a.url}\n${(a.steps ?? []).map((s, i) => `${i + 1}. ${s.value} → ${s.then}`).join('\n')}</pre>`;
      case 'text':
        return html`<pre>${a.text}</pre>`;
      case 'app':
        return html`<pre>${a.appPath}</pre>`;
    }
  }

  private _badges(item: ImportCandidate) {
    if (item.kind === 'pin') return html`<span class="badge kind">pin</span>`;
    const a = item.entry as ActionEntry;
    return html`
      <span class="badge kind">${a.kind} action</span>
      ${a.kind === 'terminal' ? html`<span class="badge warn">runs shell command</span>` : ''}
      ${a.kind === 'form' || (a.kind === 'text' && !a.copyToClipboard) ? html`<span class="badge warn">types keystrokes</span>` : ''}
      ${a.kind === 'app' ? html`<span class="badge warn">launches an app</span>` : ''}
    `;
  }

  render() {
    const spaces = spacesRegistry.get().spaces;
    return html`
      <div class="overlay" @mousedown=${(e: MouseEvent) => { if (e.target === e.currentTarget) importUrl.set(null); }}>
        <div class="dialog">
          <h3>Import shared items</h3>
          <div class="url">${this._url}</div>
          <div class="row" style="margin-bottom:8px">
            <span class="muted">Into space</span>
            <select @change=${(e: Event) => { this._spaceId = (e.target as HTMLSelectElement).value; void this._load(); }}>
              ${spaces.map((s) => html`<option value=${s.id} ?selected=${s.id === this._spaceId}>${s.name}</option>`)}
            </select>
          </div>
          <div class="body">
            ${this._loading ? html`<div class="muted">Loading…</div>` : ''}
            ${this._items.map((item) => html`
              <div class="card item">
                <input type="checkbox" .checked=${this._selected.has(item.key)} @change=${() => this._toggle('selected', item.key)} />
                <div class="item-body">
                  <div class="item-head"><strong>${item.entry.name}</strong>${this._badges(item)}</div>
                  ${this._detail(item)}
                  ${item.conflict === 'identical' ? html`<div class="conflict">You already have an identical ${item.kind}.</div>` : ''}
                  ${item.conflict === 'name' ? html`
                    <div class="conflict">
                      A ${item.kind} with this name exists.
                      <label><input type="checkbox" .checked=${this._replace.has(item.key)} @change=${() => this._toggle('replace', item.key)} /> replace it</label>
                      (otherwise keep both)
                    </div>` : ''}
                </div>
              </div>
            `)}
          </div>
          ${this._error ? html`<div class="error">${this._error}</div>` : ''}
          <div class="hint">Imported terminal and form actions ask for confirmation the first time they run.</div>
          <div class="footer">
            <button @click=${() => importUrl.set(null)}>Cancel</button>
            <button class="primary" ?disabled=${this._loading || this._selected.size === 0} @click=${() => { void this._import(); }}>
              Import ${this._selected.size > 0 ? `(${this._selected.size})` : ''}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}
