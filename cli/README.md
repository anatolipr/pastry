# pastry-clipboard

Installs, updates and opens [Pastry](https://github.com/anatolipr/pastry), a
macOS menu-bar clipboard manager (history, pins, actions launcher, spaces,
folderfoo sync and MCP tools).

```sh
npx pastry-clipboard
```

The first run downloads the latest release from GitHub, checks its SHA-256
against the digest GitHub publishes, installs `pastry.app` into
`~/Applications`, and opens it. Later runs open the installed app, updating
it first when a newer release exists. A copy you already have in
`/Applications` or `~/Applications` is updated in place.

This package contains only the launcher (no dependencies). The app itself
is the release build from GitHub.

## Options

| Option | What it does |
|---|---|
| `--offline` | Open the installed app without checking for updates |
| `--check` | Show the installed and latest versions |
| `--reinstall` | Download and install even if up to date |
| `--uninstall` | Quit Pastry and move the app to the Trash (your data stays) |

## Requirements

- macOS on Apple silicon (release builds are arm64)
- Node.js 18 or later

## First run

Pastry pastes by sending keystrokes, so macOS asks for Accessibility access.
Allow it in **System Settings → Privacy & Security → Accessibility**. After an
update, macOS may ask again.
