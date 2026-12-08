// MCP tools for Pastry, exposed through js-bridge-mcp (the same
// window.__mcpTools / __mcpSummary contract as bulletino and mindfoo).
// Runs in the main (clipboard) window only. Every tool works on the ACTIVE
// space and refuses to run when that space has MCP turned off.
//
// Deliberately small: read history, pins and actions; create pins and
// actions. No update, delete or run tools - running an action from an LLM
// would be arbitrary command execution.
import { Signal } from 'avosignals';
// eslint-disable-next-line import/no-unresolved -- the package exposes ./client through "exports" only
import { connectMcpBridge } from 'js-bridge-mcp/client';
import type { ActionEntry, ClipboardEntry, PinnedEntry } from '../shared-types';
import { clipboardHistory, fuzzyMatch, pinnedItems, pinNewItem } from '../store/clipboard-store';
import { currentSpace } from '../store/spaces-store';

export type McpState = 'disconnected' | 'connecting' | 'connected';
export const mcpState = new Signal<McpState>('disconnected', 'mcpState');
export const mcpChannel = new Signal<string>('pastry', 'mcpChannel');

const ENABLED_KEY = 'pastry.mcp.enabled';
const TRUNCATE = 200;

export function isMcpEnabled(): boolean {
  return localStorage.getItem(ENABLED_KEY) === '1';
}

const SUMMARY = 'Pastry is a macOS clipboard manager. Data is split into spaces (e.g. Personal, Work); ' +
  'these tools only see the active space. History = recent clipboard entries. Pins = saved snippets ' +
  '(name, text, tags). Actions = launcher entries of kind terminal (command, workingDirectory), url (url), ' +
  'form (url + steps: [{value, then: "tab"|"enter"|"none", waitForLoad?}] typed into a web form), ' +
  'text (text typed into the frontmost app, or copied when copyToClipboard) or app (launch an app; pass its ' +
  'name as "app"). Any text, command, url or step value may contain ::name:: placeholders the user fills ' +
  'in when running; paramOptions maps a placeholder name to suggested values. List tools truncate text to ' +
  `${TRUNCATE} characters; call get with an id for the full entry. Hidden pins are masked.`;

function requireMcpAllowed(): void {
  const space = currentSpace.get();
  if (space && !space.mcp) throw new Error(`MCP is turned off for the "${space.name}" space`);
}

function short(text: string): string {
  return text.length > TRUNCATE ? `${text.slice(0, TRUNCATE)}…` : text;
}

function ago(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

function matches(query: string | undefined, ...fields: Array<string | undefined>): boolean {
  if (!query?.trim()) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((t) => fuzzyMatch(haystack, t));
}

function historyRow(e: ClipboardEntry, full = false) {
  return { id: e.id, text: e.imageDataUrl ? '[image]' : (full ? e.text : short(e.text)), ago: ago(e.timestamp) };
}

function pinRow(p: PinnedEntry, full = false) {
  const text = p.hidden ? '[hidden]' : p.imageDataUrl && !p.text ? '[image]' : (full ? p.text : short(p.text));
  return { id: p.id, name: p.name, tags: p.tags ?? [], text };
}

function actionSummary(a: ActionEntry): string {
  switch (a.kind) {
    case 'terminal': return short(a.command ?? '');
    case 'url': return short(a.url ?? '');
    case 'form': return short(`${a.url ?? ''} (${(a.steps ?? []).length} steps)`);
    case 'text': return short(a.text ?? '');
    case 'app': return a.appPath ?? '';
  }
}

const tools = [
  {
    name: 'history_list',
    description: 'Lists recent clipboard history, newest first.',
    params: {
      query: { type: 'string', description: 'Fuzzy filter on the text', optional: true },
      limit: { type: 'number', description: 'Max rows, default 20', optional: true },
    },
    example: { query: 'jira', limit: 10 },
    fn: ({ query, limit }: { query?: string; limit?: number }) => {
      requireMcpAllowed();
      return clipboardHistory.get()
        .filter((e) => matches(query, e.text))
        .slice(0, Math.max(1, Math.min(200, limit ?? 20)))
        .map((e) => historyRow(e));
    },
  },
  {
    name: 'pin_list',
    description: 'Lists pinned snippets.',
    params: {
      query: { type: 'string', description: 'Fuzzy filter on name and text', optional: true },
      tag: { type: 'string', description: 'Only pins with this tag', optional: true },
    },
    example: { tag: 'sql' },
    fn: ({ query, tag }: { query?: string; tag?: string }) => {
      requireMcpAllowed();
      return pinnedItems.get()
        .filter((p) => (!tag || (p.tags ?? []).includes(tag)) && matches(query, p.name, p.hidden ? '' : p.text))
        .map((p) => pinRow(p));
    },
  },
  {
    name: 'action_list',
    description: 'Lists launcher actions.',
    params: {
      query: { type: 'string', description: 'Fuzzy filter on name and tags', optional: true },
      kind: { type: 'string', description: 'terminal, url, form, text or app', optional: true },
    },
    example: { kind: 'terminal' },
    fn: async ({ query, kind }: { query?: string; kind?: string }) => {
      requireMcpAllowed();
      return (await window.pastryAPI.mcpListActions())
        .filter((a) => (!kind || a.kind === kind) && matches(query, a.name, ...(a.tags ?? [])))
        .map((a) => ({ id: a.id, name: a.name, kind: a.kind, tags: a.tags ?? [], summary: actionSummary(a) }));
    },
  },
  {
    name: 'get',
    description: 'Returns one history entry, pin or action in full, by id.',
    params: { id: { type: 'string', description: 'Id from a list tool' } },
    example: { id: '3f2a…' },
    fn: async ({ id }: { id: string }) => {
      requireMcpAllowed();
      const h = clipboardHistory.get().find((e) => e.id === id);
      if (h) return { type: 'history', ...historyRow(h, true) };
      const p = pinnedItems.get().find((e) => e.id === id);
      if (p) return { type: 'pin', ...pinRow(p, true) };
      const a = (await window.pastryAPI.mcpListActions()).find((e) => e.id === id);
      if (a) {
        const { useCount: _u, lastUsedAt: _l, runConfirmed: _r, ...rest } = a;
        return { type: 'action', ...rest };
      }
      throw new Error(`No history entry, pin or action with id ${id}`);
    },
  },
  {
    name: 'pin_create',
    description: 'Creates a pin.',
    params: {
      name: { type: 'string', description: 'Short name' },
      text: { type: 'string', description: 'Snippet text; may contain ::placeholder:: tokens' },
      tags: { type: 'array', description: 'Tag names', optional: true },
      hidden: { type: 'boolean', description: 'Mask the text in the list (for secrets)', optional: true },
    },
    example: { name: 'Prod DB', text: 'psql -h ::host:: -U admin', tags: ['db'] },
    fn: ({ name, text, tags, hidden }: { name: string; text: string; tags?: string[]; hidden?: boolean }) => {
      requireMcpAllowed();
      if (!name?.trim() || !text?.trim()) throw new Error('name and text are required');
      return { id: pinNewItem(text, name, Array.isArray(tags) ? tags : [], !!hidden) };
    },
  },
  {
    name: 'action_create',
    description: 'Creates a launcher action. Give the fields for its kind (see describe_tools summary).',
    params: {
      kind: { type: 'string', description: 'terminal, url, form, text or app' },
      name: { type: 'string', description: 'Name shown in the launcher' },
      tags: { type: 'array', description: 'Tag names', optional: true },
      command: { type: 'string', description: 'terminal: shell command', optional: true },
      workingDirectory: { type: 'string', description: 'terminal: directory to run in', optional: true },
      url: { type: 'string', description: 'url/form: address to open', optional: true },
      steps: { type: 'array', description: 'form: [{value, then: tab|enter|none, waitForLoad?}]', optional: true },
      text: { type: 'string', description: 'text: text to type or copy', optional: true },
      copyToClipboard: { type: 'boolean', description: 'text: copy instead of typing', optional: true },
      app: { type: 'string', description: 'app: application name, e.g. "Slack"', optional: true },
      paramOptions: { type: 'object', description: 'Suggested values per ::placeholder:: name', optional: true },
    },
    example: { kind: 'url', name: 'Jira ticket', url: 'https://jira.example.com/browse/::ticket::', tags: ['jira'] },
    fn: async (input: Partial<ActionEntry> & { app?: string }) => {
      requireMcpAllowed();
      const entry = await window.pastryAPI.mcpCreateAction(input);
      return { id: entry.id, ...(entry.appPath ? { appPath: entry.appPath } : {}) };
    },
  },
];

let connect: ReturnType<typeof connectMcpBridge> | null = null;

function ensureBridge(): ReturnType<typeof connectMcpBridge> {
  if (connect) return connect;
  const w = window as unknown as { __mcpTools: unknown; __mcpSummary: string };
  w.__mcpTools = tools;
  w.__mcpSummary = SUMMARY;
  connect = connectMcpBridge({
    appName: 'pastry',
    onStateChange: (state, channel) => {
      mcpState.set(state);
      mcpChannel.set(channel);
    },
  });
  return connect;
}

/** Connects when MCP is enabled. Safe to call when js-bridge-mcp is not running. */
export async function initMcp(): Promise<void> {
  if (!isMcpEnabled()) return;
  await ensureBridge().init();
}

export async function setMcpEnabled(enabled: boolean): Promise<void> {
  localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0');
  if (enabled) {
    await ensureBridge().init();
  } else {
    const leave = (window as unknown as { __mcpLeaveChannel?: () => void }).__mcpLeaveChannel;
    leave?.();
    mcpState.set('disconnected');
  }
}

/** Retry a failed connection (e.g. after starting js-bridge-mcp). */
export async function reconnectMcp(): Promise<void> {
  await ensureBridge().init();
}
