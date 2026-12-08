#!/usr/bin/env node
// Launcher for Pastry, the macOS clipboard manager.
//
// Pastry is an Electron menu-bar app, not a Node program, so this package
// does not contain it. It downloads the latest release build from GitHub,
// checks its SHA-256, installs it to ~/Applications (or updates the copy
// already in /Applications or ~/Applications) and opens it.
//
// No dependencies: Node 18+ fetch, plus macOS's own ditto, plutil and open.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const REPO = 'anatolipr/pastry';
const APP_NAME = 'pastry.app';
const BUNDLE_ID = 'com.anatoli.pastry';
const USER_APPS = join(homedir(), 'Applications');

const HELP = `Usage: npx pastry-clipboard [options]

Installs or updates Pastry (macOS clipboard manager) and opens it.

Options:
  --offline     Open the installed app without checking for updates
  --check       Show installed and latest versions, then exit
  --reinstall   Download and install even if up to date
  --uninstall   Quit Pastry and move the app to the Trash (your data stays)
  --dir <path>  Use this folder instead of /Applications and ~/Applications
  --no-open     Install or update only; do not open the app
  -h, --help    Show this help

Source: https://github.com/${REPO}`;

function fail(message) {
  console.error(`pastry: ${message}`);
  process.exit(1);
}

function installedApp(candidates) {
  return candidates.find((p) => existsSync(p)) ?? null;
}

function versionOf(appPath) {
  try {
    return execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function newer(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

async function latestRelease() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pastry-launcher' },
  });
  if (!res.ok) throw new Error(`GitHub API returned ${res.status}${res.status === 403 ? ' (rate limited - try again later or use --offline)' : ''}`);
  const release = await res.json();
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const asset = (release.assets ?? []).find((a) => a.name.endsWith('.zip') && a.name.includes(`darwin-${arch}`));
  if (!asset) throw new Error(`Release ${release.tag_name} has no macOS ${arch} build`);
  return { version: release.tag_name.replace(/^v/, ''), asset };
}

async function download(asset, dest) {
  const res = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'pastry-launcher' } });
  if (!res.ok || !res.body) throw new Error(`Download failed: ${res.status}`);
  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  const hash = createHash('sha256');
  let got = 0;
  let lastPct = -1;
  const progress = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      got += chunk.length;
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (process.stderr.isTTY && pct !== lastPct) {
        lastPct = pct;
        process.stderr.write(`\rDownloading ${asset.name}  ${pct}% of ${(total / 1e6).toFixed(0)} MB`);
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), progress, createWriteStream(dest));
  if (process.stderr.isTTY) process.stderr.write('\n');
  const digest = `sha256:${hash.digest('hex')}`;
  if (asset.digest && asset.digest !== digest) {
    throw new Error(`Checksum mismatch for ${asset.name} (expected ${asset.digest}, got ${digest}) - not installing`);
  }
}

function quitRunning() {
  spawnSync('osascript', ['-e', `tell application id "${BUNDLE_ID}" to quit`], { stdio: 'ignore' });
}

async function install(release, target) {
  const work = mkdtempSync(join(tmpdir(), 'pastry-'));
  try {
    const zip = join(work, release.asset.name);
    await download(release.asset, zip);
    const extracted = join(work, 'app');
    execFileSync('ditto', ['-x', '-k', zip, extracted]);
    const appDir = readdirSync(extracted).find((n) => n.endsWith('.app'));
    if (!appDir) throw new Error('The download does not contain an .app');
    mkdirSync(join(target, '..'), { recursive: true });
    // Only the copy being replaced needs to stop running.
    if (existsSync(target)) quitRunning();
    const backup = `${target}.old`;
    rmSync(backup, { recursive: true, force: true });
    if (existsSync(target)) renameSync(target, backup);
    try {
      execFileSync('ditto', [join(extracted, appDir), target]);
    } catch (e) {
      if (existsSync(backup)) renameSync(backup, target);
      throw e;
    }
    rmSync(backup, { recursive: true, force: true });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function openApp(appPath) {
  execFileSync('open', [appPath]);
}

async function main() {
  const argv = process.argv.slice(2);
  const dirIndex = argv.indexOf('--dir');
  const dir = dirIndex >= 0 ? argv[dirIndex + 1] : null;
  if (dirIndex >= 0 && !dir) fail('--dir needs a folder path');
  const args = new Set(dirIndex >= 0 ? argv.filter((_, i) => i !== dirIndex && i !== dirIndex + 1) : argv);
  const known = ['--offline', '--check', '--reinstall', '--uninstall', '--no-open', '-h', '--help'];
  const unknown = [...args].filter((a) => !known.includes(a));
  if (unknown.length) fail(`unknown option ${unknown[0]} (see --help)`);
  const installDir = dir ?? USER_APPS;
  const candidates = dir ? [join(dir, APP_NAME)] : [join('/Applications', APP_NAME), join(USER_APPS, APP_NAME)];
  const open = args.has('--no-open') ? () => undefined : openApp;
  if (args.has('-h') || args.has('--help')) {
    console.log(HELP);
    return;
  }
  if (process.platform !== 'darwin') fail('Pastry is a macOS app; this platform is not supported.');

  const current = installedApp(candidates);
  const currentVersion = current ? versionOf(current) : null;

  if (args.has('--uninstall')) {
    if (!current) fail('Pastry is not installed.');
    quitRunning();
    execFileSync('osascript', ['-e', `tell application "Finder" to delete POSIX file "${current}"`], { stdio: 'ignore' });
    console.log(`Moved ${current} to the Trash. Your data is still in ~/Library/Application Support/pastry.`);
    return;
  }

  if (args.has('--offline')) {
    if (!current) fail('Pastry is not installed yet; run without --offline once.');
    open(current);
    return;
  }

  let release;
  try {
    release = await latestRelease();
  } catch (e) {
    if (current && !args.has('--check')) {
      console.error(`pastry: could not check for updates (${e.message}); opening the installed version.`);
      open(current);
      return;
    }
    fail(e.message);
  }

  if (args.has('--check')) {
    console.log(`Installed: ${currentVersion ? `${currentVersion} (${current})` : 'not installed'}`);
    console.log(`Latest:    ${release.version}`);
    return;
  }

  const needsInstall = !current || args.has('--reinstall') || !currentVersion || newer(release.version, currentVersion);
  if (needsInstall) {
    // Update an existing copy where it is; a new install goes to ~/Applications (no admin rights needed).
    const target = current ?? join(installDir, APP_NAME);
    console.log(current ? `Updating Pastry ${currentVersion ?? '?'} to ${release.version}…` : `Installing Pastry ${release.version} to ${target}…`);
    try {
      await install(release, target);
    } catch (e) {
      if (e.code === 'EACCES' || e.code === 'EPERM') fail(`No permission to write ${target}. Move the app to ~/Applications, or run with sudo.`);
      throw e;
    }
    if (!current) {
      console.log('\nFirst run: macOS asks for Accessibility access so Pastry can paste.');
      console.log('Allow it in System Settings → Privacy & Security → Accessibility.');
    } else {
      console.log('Updated. If pasting stops working, re-enable Pastry under Privacy & Security → Accessibility.');
    }
    open(target);
    return;
  }

  open(current);
}

main().catch((e) => fail(e.message ?? String(e)));
