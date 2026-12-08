import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { SignalWatcher } from 'avosignals';
import { currentSpace, isSpacesDialogOpen, spacesRegistry, switchSpace, syncStatuses } from '../store/spaces-store';

/** Titlebar control: the active space (color + name) and a menu to switch. */
@customElement('space-switcher')
export class SpaceSwitcher extends LitElement {
  private watcher = new SignalWatcher(this);

  /** Show "Manage spaces…" (only the main window hosts that dialog). */
  @property({ type: Boolean }) manage = false;

  @state() private _open = false;

  static styles = css`
    :host { -webkit-app-region: no-drag; position: relative; display: inline-flex; }
    .btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: transparent; border: 1px solid var(--border-soft); border-radius: 10px;
      color: var(--text-primary); cursor: pointer; font-size: 11px; font-weight: 600;
      padding: 1px 8px; line-height: 16px;
    }
    .btn:hover { background: var(--bg-hover); }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .sync { font-size: 10px; color: var(--text-muted); font-weight: 400; }
    .sync.error { color: var(--accent-danger); }
    .menu {
      position: absolute; top: 22px; left: 0; z-index: 300; min-width: 180px;
      background: var(--bg-dialog); border: 1px solid var(--border-dialog); border-radius: 8px;
      box-shadow: 0 6px 20px rgba(0,0,0,0.35); padding: 4px;
    }
    .item {
      display: flex; align-items: center; gap: 8px; width: 100%;
      background: none; border: none; color: var(--text-primary); text-align: left;
      font-size: 12px; padding: 6px 8px; border-radius: 5px; cursor: pointer;
    }
    .item:hover { background: var(--bg-hover); }
    .item.active { font-weight: 700; }
    .kbd { margin-left: auto; color: var(--text-muted); font-size: 10px; }
    .sep { height: 1px; background: var(--divider); margin: 4px 0; }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('mousedown', this._onDocDown);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('mousedown', this._onDocDown);
  }

  private _onDocDown = (e: MouseEvent): void => {
    if (this._open && !e.composedPath().includes(this)) this._open = false;
  };

  render() {
    const space = currentSpace.get();
    if (!space) return html``;
    const reg = spacesRegistry.get();
    const status = syncStatuses.get()[space.id];
    const syncLabel = status?.state === 'syncing' ? '⟳' : status?.state === 'error' ? '!' : '';
    return html`
      <button class="btn" title="Space: ${space.name}${status?.error ? ` — sync: ${status.error}` : ''}" @click=${() => { this._open = !this._open; }}>
        <span class="dot" style="background:${space.color}"></span>
        <span>${space.name}</span>
        ${syncLabel ? html`<span class="sync ${status?.state === 'error' ? 'error' : ''}">${syncLabel}</span>` : ''}
      </button>
      ${this._open ? html`
        <div class="menu">
          ${reg.spaces.map((s, i) => html`
            <button class="item ${s.id === space.id ? 'active' : ''}" @click=${() => { this._open = false; switchSpace(s.id); }}>
              <span class="dot" style="background:${s.color}"></span>
              <span>${s.name}</span>
              ${i < 9 ? html`<span class="kbd">⌘${i + 1}</span>` : ''}
            </button>
          `)}
          ${this.manage ? html`
            <div class="sep"></div>
            <button class="item" @click=${() => { this._open = false; isSpacesDialogOpen.set(true); }}>Manage spaces &amp; sync…</button>
          ` : ''}
        </div>
      ` : ''}
    `;
  }
}
