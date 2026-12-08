# Spaces, MCP tools, folderfoo sync and sharing — design

Status: design approved 2026-12-08; all phases implemented 2026-12-08 (see "Implementation notes" at the end).
Decisions were collected in a form (channel `pastry-spaces-design`). Each
"Decision" line below records the chosen option.

## Goals

1. Keep personal and work clipboard data apart: **spaces**.
2. Let an LLM read history/pins and quick-add pins and actions: **MCP tools**.
3. Persist pins and actions in folderfoo: **sync**.
4. Share pins and actions by URL, and let the recipient preview and
   cherry-pick what to import: **sharing**.

## Phases

| Phase | Scope |
|---|---|
| 0 | Spaces, local only: registry, per-space files, migration, switcher |
| 1 | MCP tools, scoped to the active space |
| 2 | folderfoo auth (per-space account) and account-mode sync |
| 3 | Share out (public links, snapshot) and cherry-pick import |
| 4 | Team spaces (`sync.mode = 'team'`) |
| 5 | Auto-route clipboard to a space by source app |

Spaces come first because MCP, sync and sharing are all scoped by space.

---

## 1. Spaces (phase 0)

Modeled on scaffoldify's Personal + team spaces (folderfoo
`public/scaffoldify/space.js`), with stronger local isolation.

### Model

```ts
interface Space {
  id: string;            // 'personal', 'work', ...
  name: string;
  color: string;         // tints menu-bar icon and window header
  sync: { mode: 'local' }
      | { mode: 'account'; account: string; folder: string }
      | { mode: 'team'; account: string; team: string };
  mcp: boolean;          // allow MCP tools while this space is active
}
```

### Per space vs global

- Per space: clipboard history, pins, actions, placeholder history, URL
  scratchpad. **Decision: history is per space, fully isolated.**
- Global: shortcuts, theme, max image size, double-tap setting.

### Local storage

```
userData/spaces.json                   { spaces: Space[], activeSpaceId }
userData/spaces/<id>/pastry-store.json
userData/spaces/<id>/actions.json
userData/spaces/<id>/placeholder-history.json
userData/spaces/<id>/url-scratchpad.json
```

Migration: on first launch, move the current top-level files into
`spaces/personal/` and create `spaces.json` with one `personal` space.

Main process owns `activeSpaceId`. All existing `store:*`, `actions:*`,
`placeholder-history:*` and `url-scratchpad:*` IPC handlers resolve paths
through the active space.

### Isolation rules

1. Clipboard capture writes only to the active space's history.
2. Switching space reloads every store in both windows (main and Actions).
   No item from the previous space stays rendered.
3. Nothing crosses spaces automatically. Pins and actions have explicit
   **Copy to…** / **Move to…**. History has no cross-space copy.
4. MCP tools see only the active space, and only when `space.mcp` is true.
5. Reminders keep firing for pins in inactive spaces; the reminder popup
   names the space.

### Switching UX

- Switcher in the header of the main window and the Actions window.
- Cmd+1..9 inside the windows switch space.
- Menu-bar icon tinted with the space color; tooltip "Pastry — <name>".
- Toast on switch.

### Cross-window consistency (fix needed anyway)

`renderer.ts` runs in both windows, and each holds its own copy of the
stores. Main process broadcasts `actions:changed`, `store:changed` and
`space:changed` to every window other than the sender; receivers reload.
Without this, a save from one window overwrites the other's changes.

---

## 2. MCP tools (phase 1)

Same contract as bulletino (`mcpbridge.mjs`, `mcp-connect.mjs`): tools are
`{ name, description, params, example, fn }`, connection through
`connectMcpBridge({ appName: 'pastry' })` from the npm package
`js-bridge-mcp/client` (as mindfoo does), to the local server on
`localhost:8766`.

Hosted in the **main window only**, so there is one connection.

**Decision: six tools, as proposed.**

| Tool | Params | Returns |
|---|---|---|
| `history_list` | `query?`, `limit = 20` | `[{ id, text (≤200 chars), ago }]`; images as `[image]` |
| `pin_list` | `query?`, `tag?` | `[{ id, name, tags, text (≤200 chars) }]`; hidden pins masked |
| `action_list` | `query?`, `kind?` | `[{ id, name, kind, tags, summary }]` |
| `get` | `id` | Full history entry, pin or action; hidden pins stay masked |
| `pin_create` | `name`, `text`, `tags?`, `hidden?` | `{ id }` |
| `action_create` | `kind`, `name`, `tags?`, kind fields | `{ id }` |

- `action_create` kind fields: `command`/`workingDirectory` (terminal),
  `url` (url), `url` + `steps` (form), `text`/`copyToClipboard` (text),
  `app` (app name such as "Slack", resolved in main process to an `.app`
  path in `/Applications` or `~/Applications`), `paramOptions?`.
- No update, delete or run tools. Running a terminal action from an LLM is
  arbitrary code execution.
- `__mcpSummary` (~150 words): action kinds, `::placeholder::` syntax and
  `paramOptions`, form step `then: tab | enter | none` and `waitForLoad`.
- When the active space has `mcp: false`, every tool returns an error
  saying MCP is disabled for this space.
- UI: "MCP: Connect" toggle and status in Settings; remembered and
  reconnected on launch. Check `connect-src` in `index.html` CSP allows
  `ws://localhost:8766`.

---

## 3. folderfoo auth and sync (phase 2)

### Transport

- All folderfoo HTTP runs in the **main process** with Node `fetch` and an
  `Authorization: Bearer` token. folderfoo's `/login` and `/refresh` return
  a token and `requireAuth` accepts it, so there is no CORS or cookie
  problem (the packaged renderer is `file://`, which folderfoo's
  allow-list and `SameSite=None; Secure` cookie do not suit).
- Renderer calls main over IPC (`accounts:*`, `sync:*`, `share:*`,
  `import:*`).
- Tenant id `pstr`, sent as `X-Tenant-Id`. Add `.usesfolderfoo` with
  `pstr` at the repo root.

### Auth

**Decision: one folderfoo account per space**, each in its own cookie
partition, so personal data never reaches a work account and vice versa.

- Login: username and password in the Spaces & Sync dialog, sent to
  `POST /login`. The password is not stored; the returned token is
  encrypted with Electron `safeStorage` (macOS Keychain) in
  `userData/accounts.json`. Each account is separate, so per-space
  accounts need no cookie partitions.
- Refresh: on a 401, `POST /refresh` once with the stored token, then
  retry. folderfoo caps a session at 20 days; after that the account shows
  "Logged out" and needs a new login.
- Registration stays on the folderfoo web app (it requires TOTP setup).

### Remote layout

One file per item, so each item can be shared on its own. folderfoo names
allow `[0-9a-zA-Z_]` only, so ids drop hyphens.

```
pastry/<folder>/pins/pin_<id>
pastry/<folder>/actions/action_<id>
```

Item file: `{ v: 1, type: 'pastry.pin' | 'pastry.action', entry, updatedAt }`.

Stripped before upload: `useCount`, `lastUsedAt`, `pastedAt`,
`reminderAt`, `imageDataUrl` (no images in v1).

### What syncs

**Decision: all pins and actions in the space; hidden pins excluded.**
Clipboard history never syncs.

Update: what syncs is configurable per space (`space.syncParts`, two
checkboxes in the Spaces tab). Default is pins only; actions sync only
when turned on. Turning a kind off leaves local and remote copies alone
and drops that kind's sync baseline, so turning it back on merges like a
first sync (union, no deletions).

### Sync algorithm

- Local JSON stays the source of truth; the app works offline.
- Each item gets `remote: { path, syncedAt }`.
- Push: debounced, per changed item. On 409 (changed elsewhere), compare
  `updatedAt`; newer wins.
- Pull: on launch and on focus, `changed-since` for the space's folder.
- Delete: a local delete moves the remote file to trash. A remote file
  that disappears deletes the local item only if it has `syncedAt`.

---

## 4. Sharing and cherry-pick import (phase 3)

### Share out

**Decision: snapshot copy.** Sharing copies the selected items into
`pastry/<folder>/shared/<slug>/` and creates a public link
(`POST /public-links`) to that file or folder. Later local edits do not
leak into the shared copy.

- One item: context menu **Copy share link**.
- Several items: multi-select in export mode, **Share selection**.
- **Manage links**: `GET /public-links`, revoke with
  `DELETE /public-links/:id`.
- Before publishing: scan for likely secrets (tokens, keys, `password=`)
  and warn. Hidden pins need explicit confirmation.
- Links come from the active space's account.

### Receive

**Decision: all three entry points.**

1. Clipboard detection: a copied folderfoo public link for tenant `pstr`
   shows an **Import shared items** chip in the history list.
2. `pastry://import?token=…` protocol handler
   (`app.setAsDefaultProtocolClient`).
3. Manual **Import link…** menu item.

### Preview dialog

- Main process fetches `GET /public/:token` (no account needed).
- One row per item: checkbox, kind, name, content preview. Terminal
  commands, form steps, URLs and app paths show in full; terminal actions
  get a "runs shell command" badge.
- Target space selector, default the active space.
- Dedupe: "identical, skip"; "same name: replace or keep both".
- **Import selected**: new local ids, plus
  `source: { token, path, importedAt }` for a later "update available".

### Safety

**Decision: imported terminal and form actions confirm on first run.**
The confirmation shows the full command or steps.

---

## 5. Team spaces (phase 4)

`sync.mode: 'team'` maps a space to a folderfoo `@team` folder, reached
through `shared-with-me` like scaffoldify and the memory bucket. Team
pins and actions sync to all members. Guests get read-only items (lock
badge, no edit or delete). Layout: `@team/pastry/pins/…`,
`@team/pastry/actions/…`.

## 6. Auto-route by source app (phase 5)

Rules map source apps to spaces (e.g. Slack, Outlook → Work). Needs the
frontmost app's bundle id at copy time, via `osascript` or a small native
helper; Electron has no API for it. Until then, rely on strong visual cues
for the active space.

## Open items

- folderfoo's `agent-integration-guide.md` still says sharing is out of
  scope; the server has shares, share links, public links and teams.
- Help dialog (`settings-dialog.ts`, see AGENTS.md) needs updating per
  phase.

---

## Implementation notes (2026-12-08)

Code map:

| Area | Files |
|---|---|
| Space storage, migration, versions | `src/main/spaces.ts` |
| folderfoo client, accounts | `src/main/folderfoo.ts` |
| Sync engine | `src/main/sync.ts` |
| Share out, import | `src/main/sharing.ts` |
| IPC, clipboard routing, protocol, tray | `src/main.ts` |
| Space/version binding per window | `src/preload.ts` |
| Renderer state | `src/store/spaces-store.ts` |
| UI | `space-switcher.ts`, `spaces-dialog.ts`, `import-dialog.ts`, `share-helpers.ts`, `dialog-styles.ts` in `src/components/` |
| MCP tools | `src/mcp/mcp-bridge.ts` |

Details that differ from or add to the design above:

- Storage: one `spaces/<id>/store.json` per space (history, pins, actions,
  placeholder history, URL scratchpad) instead of four files. App-wide
  settings are in `settings.json`. The old `pastry-store.json` is kept as
  `pastry-store.json.pre-spaces.bak`.
- Space switch: main asks both windows to flush pending saves
  (`space:flush`), waits 250 ms, changes the active space and reloads both
  windows.
- Stale saves: pins and actions carry a version. Only changes from outside
  the owning window (sync pull, import, MCP `action_create`, copy-to-space)
  bump it; a save with an older version is dropped and the window reloads
  that part.
- Sync conflict rule: when both sides changed since the last sync, the
  local copy wins. A 403 on push (team guest) marks the space read-only;
  remote then wins and local deletes are restored.
- Share links: folderfoo's `GET /public-links` never returns tokens, so
  Pastry keeps its own list in `userData/shared-links.json`. Revoke calls
  `DELETE /public-links/:id` and trashes the snapshot folder.
- Link URL format is `<host>/p/<token>`; `pastry://import?url=<that url>`
  also works. The protocol is registered in `forge.config.ts`.
- Item menu (right-click a pin or action) is a native Electron menu: Copy
  share link, Copy to space, Move to space (and Edit for actions).
- Auto-route reads the frontmost app name with `osascript` when a copy is
  detected; matching captures for a non-active space are written straight
  to that space's file.
- MCP connection state is per machine (`localStorage`), enabled in the
  MCP tab of the Spaces & Sync dialog.

Verified against a throwaway local folderfoo server (isolated tenants and
users files): first sync, remote edit/add/delete pulled, local edit/delete
pushed, idempotent re-sync, hidden pins excluded, share + preview +
cherry-pick import, team sync with a read-only guest, and the legacy store
migration. Not verified: the UI in a running app, and MCP against a live
js-bridge-mcp server.
