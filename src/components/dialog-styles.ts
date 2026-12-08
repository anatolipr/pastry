import { css } from 'lit';

/** Shared look for the spaces/import dialogs (matches settings-dialog). */
export const dialogStyles = css`
  :host { display: contents; }
  .overlay {
    position: fixed; inset: 0; background: var(--overlay-bg);
    display: flex; align-items: center; justify-content: center; z-index: 100;
  }
  .dialog {
    background: var(--bg-dialog); border: 1px solid var(--border-dialog); border-radius: 10px;
    padding: 16px 20px; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5);
    color: var(--text-primary); font-size: 12px;
    display: flex; flex-direction: column; max-height: calc(100vh - 40px);
  }
  h3 { margin: 0 0 12px; font-size: 14px; font-weight: 600; letter-spacing: 0.02em; }
  .body { overflow-y: auto; flex: 1; min-height: 0; }
  .muted { color: var(--text-muted); }
  .hint { color: var(--text-hint); font-size: 11px; line-height: 1.4; margin: 6px 0; }
  .error { color: var(--accent-danger); font-size: 11px; margin: 6px 0; }
  input[type=text], input[type=password], input[type=url], select {
    background: var(--bg-input); border: 1px solid var(--border-input-strong); border-radius: 5px;
    color: var(--text-primary); font-size: 12px; padding: 5px 8px; outline: none; min-width: 0;
  }
  input:focus, select:focus { border-color: var(--border-focus); }
  input[type=color] { width: 26px; height: 22px; padding: 0; border: none; background: none; cursor: pointer; }
  button {
    border-radius: 5px; cursor: pointer; font-size: 12px; padding: 5px 10px;
    border: 1px solid var(--border-input-strong); background: transparent; color: var(--text-secondary);
    white-space: nowrap;
  }
  button:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
  button:disabled { opacity: 0.45; cursor: default; }
  button.primary { background: var(--save-btn-bg); color: var(--save-btn-color); border-color: transparent; font-weight: 600; }
  button.primary:hover:not(:disabled) { background: var(--save-btn-hover); color: var(--save-btn-color); }
  button.danger { color: var(--accent-danger); }
  .row { display: flex; align-items: center; gap: 8px; }
  .footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  .card { border: 1px solid var(--border-soft); border-radius: 8px; padding: 10px; margin-bottom: 8px; }
  .badge {
    display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 8px;
    border: 1px solid var(--border-soft); color: var(--text-muted);
  }
  .badge.warn { color: var(--accent-danger); border-color: var(--accent-danger); }
  pre {
    white-space: pre-wrap; word-break: break-all; margin: 6px 0 0; font-size: 11px;
    background: var(--cmd-block-bg); border: 1px solid var(--cmd-block-border); color: var(--cmd-block-color);
    border-radius: 5px; padding: 6px 8px; max-height: 120px; overflow-y: auto; user-select: text;
  }
`;
