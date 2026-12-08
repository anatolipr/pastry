import { LitElement, html, css } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { SignalWatcher } from 'avosignals';
import { syncsPart, type SharedLinkInfo, type Space, type SpaceRoute, type SpaceSync, type SyncParts } from '../shared-types';
import {
  accounts, errorMessage, importUrl, isSpacesDialogOpen, loadAccounts, showToast, spacesRegistry, syncStatuses,
} from '../store/spaces-store';
import { isMcpEnabled, mcpChannel, mcpState, reconnectMcp, setMcpEnabled } from '../mcp/mcp-bridge';
import { dialogStyles } from './dialog-styles';

type Tab = 'spaces' | 'accounts' | 'links' | 'routes' | 'mcp';

const DEFAULT_HOST = 'https://files.cuul.cc';

function timeAgo(ts?: number): string {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** Spaces, folderfoo accounts, shared links, auto-route rules and MCP. */
@customElement('spaces-dialog')
export class SpacesDialog extends LitElement {
  private watcher = new SignalWatcher(this);

  @state() private _tab: Tab = 'spaces';
  @state() private _error = '';
  @state() private _busy = false;
  // Accounts tab
  @state() private _host = DEFAULT_HOST;
  @state() private _username = '';
  @state() private _password = '';
  // Links tab
  @state() private _links: SharedLinkInfo[] = [];
  @state() private _importInput = '';
  // Routes tab
  @state() private _routes: SpaceRoute[] = [];
  // Teams per account, for the team picker
  @state() private _teams: Record<string, string[]> = {};
  @state() private _mcpEnabled = isMcpEnabled();

  static styles = [dialogStyles, css`
    .dialog { width: 520px; height: 480px; }
    .tabs { display: flex; gap: 4px; margin-bottom: 12px; border-bottom: 1px solid var(--divider); }
    .tab {
      border: none; border-bottom: 2px solid transparent; border-radius: 0; padding: 6px 10px;
      background: none; color: var(--text-muted); font-weight: 600;
    }
    .tab.on { color: var(--text-primary); border-bottom-color: var(--accent-history); }
    .space-head { display: flex; align-items: center; gap: 8px; }
    .space-head input[type=text] { flex: 1; font-weight: 600; }
    .space-sync { display: flex; align-items: center; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
    .space-sync input[type=text] { width: 120px; }
    .status { margin-top: 6px; font-size: 11px; color: var(--text-muted); display: flex; gap: 8px; align-items: center; }
    .status.error { color: var(--accent-danger); }
    .grid { display: grid; grid-template-columns: 90px 1fr; gap: 6px 8px; align-items: center; }
    .link-url { font-family: ui-monospace, monospace; font-size: 11px; color: var(--text-secondary); word-break: break-all; user-select: text; }
    label.chk { display: flex; align-items: center; gap: 6px; color: var(--text-secondary); }
  `];

  connectedCallback(): void {
    super.connectedCallback();
    this._routes = spacesRegistry.get().routes.map((r) => ({ ...r }));
    void loadAccounts();
    void this._loadLinks();
    for (const s of spacesRegistry.get().spaces) {
      if (s.sync.mode === 'team') void this._loadTeams(s.sync.accountId);
    }
  }

  private async _run(fn: () => Promise<unknown>): Promise<void> {
    this._error = '';
    this._busy = true;
    try {
      await fn();
    } catch (e) {
      this._error = errorMessage(e);
    } finally {
      this._busy = false;
    }
  }

  private async _loadLinks(): Promise<void> {
    this._links = await window.pastryAPI.listSharedLinks();
  }

  private async _loadTeams(accountId: string): Promise<void> {
    if (!accountId || this._teams[accountId]) return;
    try {
      const teams = await window.pastryAPI.listTeams(accountId);
      this._teams = { ...this._teams, [accountId]: teams.map((t) => t.slug) };
    } catch {
      this._teams = { ...this._teams, [accountId]: [] };
    }
  }

  private _upsert(space: Space, patch: Partial<Space>): void {
    void this._run(() => window.pastryAPI.upsertSpace({ ...space, ...patch }));
  }

  private _setSync(space: Space, mode: SpaceSync['mode'], patch: { accountId?: string; folder?: string; team?: string } = {}): void {
    const current = space.sync;
    const accountId = patch.accountId ?? (current.mode !== 'local' ? current.accountId : accounts.get()[0]?.id ?? '');
    let sync: SpaceSync;
    if (mode === 'local') sync = { mode: 'local' };
    else if (mode === 'account') sync = { mode, accountId, folder: patch.folder ?? (current.mode === 'account' ? current.folder : space.id) };
    else sync = { mode, accountId, team: patch.team ?? (current.mode === 'team' ? current.team : '') };
    if (mode !== 'local' && !accountId) {
      this._error = 'Add a folderfoo account first (Accounts tab)';
      return;
    }
    if (sync.mode === 'team') void this._loadTeams(sync.accountId);
    this._upsert(space, { sync });
  }

  private _close(): void {
    isSpacesDialogOpen.set(false);
  }

  render() {
    const tabs: Array<[Tab, string]> = [['spaces', 'Spaces'], ['accounts', 'Accounts'], ['links', 'Shared links'], ['routes', 'Auto-route'], ['mcp', 'MCP']];
    return html`
      <div class="overlay" @mousedown=${(e: MouseEvent) => { if (e.target === e.currentTarget) this._close(); }}>
        <div class="dialog">
          <h3>Spaces &amp; Sync</h3>
          <div class="tabs">
            ${tabs.map(([id, label]) => html`<button class="tab ${this._tab === id ? 'on' : ''}" @click=${() => { this._tab = id; this._error = ''; }}>${label}</button>`)}
          </div>
          <div class="body">
            ${this._tab === 'spaces' ? this._renderSpaces() : ''}
            ${this._tab === 'accounts' ? this._renderAccounts() : ''}
            ${this._tab === 'links' ? this._renderLinks() : ''}
            ${this._tab === 'routes' ? this._renderRoutes() : ''}
            ${this._tab === 'mcp' ? this._renderMcp() : ''}
          </div>
          ${this._error ? html`<div class="error">${this._error}</div>` : ''}
          <div class="footer"><button @click=${this._close}>Close</button></div>
        </div>
      </div>
    `;
  }

  // ---------------------------------------------------------------------------

  private _renderSpaces() {
    const reg = spacesRegistry.get();
    const accts = accounts.get();
    return html`
      <div class="hint">Each space has its own history, pins and actions. Nothing moves between spaces unless you use Copy to / Move to. Switch with ⌘1…⌘9.</div>
      ${reg.spaces.map((space) => {
        const status = syncStatuses.get()[space.id];
        const sync = space.sync;
        return html`
          <div class="card">
            <div class="space-head">
              <input type="color" .value=${space.color} @change=${(e: Event) => this._upsert(space, { color: (e.target as HTMLInputElement).value })} />
              <input type="text" .value=${space.name} @change=${(e: Event) => this._upsert(space, { name: (e.target as HTMLInputElement).value })} />
              ${space.id === reg.activeSpaceId ? html`<span class="badge">active</span>` : ''}
              <label class="chk" title="Let MCP tools read and add items while this space is active">
                <input type="checkbox" .checked=${space.mcp} @change=${(e: Event) => this._upsert(space, { mcp: (e.target as HTMLInputElement).checked })} /> MCP
              </label>
              <button class="danger" ?disabled=${space.id === reg.activeSpaceId || reg.spaces.length <= 1}
                title=${space.id === reg.activeSpaceId ? 'Switch to another space first' : 'Delete this space and its data'}
                @click=${async () => {
                  const ok = await window.pastryAPI.confirm({ message: `Delete space "${space.name}"?`, detail: 'Its history, pins and actions on this Mac are deleted. Synced copies on folderfoo stay.', ok: 'Delete' });
                  if (ok) void this._run(() => window.pastryAPI.deleteSpace(space.id));
                }}>Delete</button>
            </div>
            <div class="space-sync">
              <span class="muted">Sync</span>
              <select .value=${sync.mode} @change=${(e: Event) => this._setSync(space, (e.target as HTMLSelectElement).value as SpaceSync['mode'])}>
                <option value="local" ?selected=${sync.mode === 'local'}>Off (this Mac only)</option>
                <option value="account" ?selected=${sync.mode === 'account'}>folderfoo account</option>
                <option value="team" ?selected=${sync.mode === 'team'}>folderfoo team</option>
              </select>
              ${sync.mode !== 'local' ? html`
                <select @change=${(e: Event) => this._setSync(space, sync.mode, { accountId: (e.target as HTMLSelectElement).value })}>
                  ${accts.map((a) => html`<option value=${a.id} ?selected=${a.id === sync.accountId}>${a.username} @ ${a.host.replace(/^https?:\/\//, '')}</option>`)}
                </select>
              ` : ''}
              ${sync.mode === 'account' ? html`
                <span class="muted">folder</span>
                <input type="text" .value=${sync.folder} @change=${(e: Event) => this._setSync(space, 'account', { folder: (e.target as HTMLInputElement).value })} />
              ` : ''}
              ${sync.mode === 'team' ? html`
                <span class="muted">team</span>
                ${(this._teams[sync.accountId] ?? []).length > 0 ? html`
                  <select @change=${(e: Event) => this._setSync(space, 'team', { team: (e.target as HTMLSelectElement).value })}>
                    <option value="" ?selected=${!sync.team}>Choose…</option>
                    ${this._teams[sync.accountId].map((t) => html`<option value=${t} ?selected=${t === sync.team}>@${t}</option>`)}
                  </select>
                ` : html`
                  <input type="text" placeholder="team-slug" .value=${sync.team} @change=${(e: Event) => this._setSync(space, 'team', { team: (e.target as HTMLInputElement).value })} />
                `}
              ` : ''}
            </div>
            ${sync.mode !== 'local' ? html`
              <div class="status ${status?.state === 'error' ? 'error' : ''}">
                <span>${status?.state === 'syncing' ? 'Syncing…' : status?.state === 'error' ? status.error : `Synced ${timeAgo(status?.lastSyncAt)}`}</span>
                ${status?.readOnly ? html`<span class="badge">read-only</span>` : ''}
                <button ?disabled=${status?.state === 'syncing'} @click=${() => { void window.pastryAPI.syncNow(space.id); }}>Sync now</button>
              </div>
              <div class="space-sync">
                <span class="muted">Sync what</span>
                ${(['pins', 'actions'] as Array<keyof SyncParts>).map((part) => html`
                  <label class="chk">
                    <input type="checkbox" .checked=${syncsPart(space, part)}
                      @change=${(e: Event) => this._upsert(space, { syncParts: { pins: syncsPart(space, 'pins'), actions: syncsPart(space, 'actions'), [part]: (e.target as HTMLInputElement).checked } })} />
                    ${part === 'pins' ? 'Pins' : 'Actions'}
                  </label>
                `)}
              </div>
              <div class="hint">Clipboard history and hidden pins never leave this Mac. Turning a kind off stops syncing it; copies already on folderfoo stay.</div>
            ` : ''}
          </div>
        `;
      })}
      <button @click=${() => this._run(() => window.pastryAPI.upsertSpace({ name: `Space ${reg.spaces.length + 1}` }))}>+ Add space</button>
    `;
  }

  private _renderAccounts() {
    return html`
      <div class="hint">folderfoo accounts used for sync and share links. Use separate accounts for work and personal spaces to keep them apart. Passwords are not stored; a session token is kept in the macOS Keychain.</div>
      ${accounts.get().map((a) => html`
        <div class="card row">
          <div style="flex:1">
            <div><strong>${a.username}</strong> <span class="muted">${a.host}</span></div>
            <div class="muted">${a.loggedIn ? 'Logged in' : 'Logged out'}</div>
          </div>
          ${a.loggedIn
            ? html`<button @click=${() => this._run(async () => { await window.pastryAPI.logoutAccount(a.id); await loadAccounts(); })}>Log out</button>`
            : html`<button @click=${() => { this._host = a.host; this._username = a.username; }}>Log in…</button>`}
          <button class="danger" @click=${() => this._run(async () => { await window.pastryAPI.removeAccount(a.id); await loadAccounts(); })}>Remove</button>
        </div>
      `)}
      <div class="card">
        <div class="grid">
          <span class="muted">Server</span>
          <input type="url" .value=${this._host} @input=${(e: Event) => { this._host = (e.target as HTMLInputElement).value; }} />
          <span class="muted">Username</span>
          <input type="text" .value=${this._username} @input=${(e: Event) => { this._username = (e.target as HTMLInputElement).value; }} />
          <span class="muted">Password</span>
          <input type="password" .value=${this._password} @input=${(e: Event) => { this._password = (e.target as HTMLInputElement).value; }}
            @keydown=${(e: KeyboardEvent) => { if (e.key === 'Enter') this._login(); }} />
        </div>
        <div class="footer" style="margin-top:8px">
          <button class="primary" ?disabled=${this._busy || !this._username || !this._password} @click=${this._login}>Log in</button>
        </div>
      </div>
    `;
  }

  private _login = (): void => {
    void this._run(async () => {
      await window.pastryAPI.loginAccount({ host: this._host, username: this._username, password: this._password });
      this._password = '';
      await loadAccounts();
      showToast('Logged in');
    });
  };

  private _renderLinks() {
    return html`
      <div class="card">
        <div class="row">
          <input type="url" style="flex:1" placeholder="Paste a shared Pastry link to import…" .value=${this._importInput}
            @input=${(e: Event) => { this._importInput = (e.target as HTMLInputElement).value; }} />
          <button class="primary" ?disabled=${!this._importInput.trim()} @click=${() => { importUrl.set(this._importInput.trim()); this._close(); }}>Preview</button>
        </div>
      </div>
      <div class="hint">Links you created (right-click a pin or action → Copy share link). A link shows a frozen copy; later edits are not shared.</div>
      ${this._links.length === 0 ? html`<div class="muted">No shared links yet.</div>` : ''}
      ${this._links.map((l) => html`
        <div class="card">
          <div class="row">
            <strong style="flex:1">${l.label}</strong>
            <button @click=${() => { window.pastryAPI.writeClipboard(l.url); showToast('Link copied'); }}>Copy</button>
            <button class="danger" @click=${() => this._run(async () => { await window.pastryAPI.revokeSharedLink(l.id); await this._loadLinks(); })}>Revoke</button>
          </div>
          <div class="link-url">${l.url}</div>
          ${l.expiresAt ? html`<div class="muted">Expires ${new Date(l.expiresAt).toLocaleDateString()}</div>` : ''}
        </div>
      `)}
    `;
  }

  private _renderRoutes() {
    const spaces = spacesRegistry.get().spaces;
    return html`
      <div class="hint">Clipboard copied while one of these apps is in front goes to the chosen space, whichever space is active. Use the app name as shown in the menu bar (e.g. "Slack", "Microsoft Outlook").</div>
      ${this._routes.map((r, i) => html`
        <div class="row" style="margin-bottom:6px">
          <input type="text" style="flex:1" placeholder="App name" .value=${r.app}
            @input=${(e: Event) => { this._routes = this._routes.map((x, j) => (j === i ? { ...x, app: (e.target as HTMLInputElement).value } : x)); }} />
          <select @change=${(e: Event) => { this._routes = this._routes.map((x, j) => (j === i ? { ...x, spaceId: (e.target as HTMLSelectElement).value } : x)); }}>
            ${spaces.map((s) => html`<option value=${s.id} ?selected=${s.id === r.spaceId}>${s.name}</option>`)}
          </select>
          <button class="danger" @click=${() => { this._routes = this._routes.filter((_, j) => j !== i); }}>✕</button>
        </div>
      `)}
      <div class="row">
        <button @click=${() => { this._routes = [...this._routes, { app: '', spaceId: spaces[0]?.id ?? '' }]; }}>+ Add rule</button>
        <span style="flex:1"></span>
        <button class="primary" @click=${() => this._run(async () => { await window.pastryAPI.setSpaceRoutes(this._routes); showToast('Rules saved'); })}>Save rules</button>
      </div>
    `;
  }

  private _renderMcp() {
    const state = mcpState.get();
    return html`
      <div class="hint">Lets an LLM (through the js-bridge-mcp server on localhost:8766) list history, pins and actions, and add pins and actions, in the active space. It cannot run, edit or delete anything. Turn MCP off per space in the Spaces tab.</div>
      <div class="card">
        <label class="chk">
          <input type="checkbox" .checked=${this._mcpEnabled} @change=${async (e: Event) => {
            this._mcpEnabled = (e.target as HTMLInputElement).checked;
            await setMcpEnabled(this._mcpEnabled);
          }} /> Enable MCP connection
        </label>
        <div class="status">
          <span>Status: ${state}${state === 'connected' ? html` (channel <strong>${mcpChannel.get()}</strong>)` : ''}</span>
          ${this._mcpEnabled && state !== 'connected' ? html`<button @click=${() => { void reconnectMcp(); }}>Retry</button>` : ''}
        </div>
        ${this._mcpEnabled && state === 'disconnected' ? html`<div class="hint">Not connected. Start js-bridge-mcp (npx js-bridge-mcp) and press Retry.</div>` : ''}
      </div>
    `;
  }
}
