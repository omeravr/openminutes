// In-app updates from GitHub releases: check the latest release, download its DMG, swap the app bundle, relaunch.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { ROOT } from './config.js';

const REPO = 'omeravr/openminutes';
const VERSION_FILE = path.join(ROOT, 'VERSION');  // written by release.sh; absent in dev checkouts
export const VERSION = fs.existsSync(VERSION_FILE) ? fs.readFileSync(VERSION_FILE, 'utf8').trim() : 'dev';
const APP = path.resolve(ROOT, '../../..');  // OpenMinutes.app when running from a release bundle

export function newer(a, b) {
  const p = (v) => v.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

let cache = { at: 0, value: null };
export async function checkUpdate(force = false) {
  if (VERSION === 'dev') return { version: VERSION, available: false };
  if (!force && cache.value && Date.now() - cache.at < 6 * 3600e3) return cache.value;
  // the github.com redirect, not the API: the API allows 60 calls/hour per IP, shared by a whole office
  const r = await fetch(`https://github.com/${REPO}/releases/latest`, { redirect: 'manual', headers: { 'user-agent': 'OpenMinutes' } });
  const tag = (r.headers.get('location') || '').match(/\/tag\/(v[\d.]+)$/)?.[1];
  if (!tag) throw new Error(`Update check failed (${r.status})`);
  const latest = tag.slice(1);
  cache = { at: Date.now(), value: { version: VERSION, latest, available: newer(latest, VERSION), url: `https://github.com/${REPO}/releases/tag/${tag}`, asset: `https://github.com/${REPO}/releases/download/${tag}/OpenMinutes-${tag}.dmg` } };
  return cache.value;
}

export async function installUpdate() {
  const u = await checkUpdate();
  if (!u.available) throw new Error('Already up to date');
  if (!APP.endsWith('.app')) throw new Error('Not running from an installed app');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'om-update-'));
  const dmg = path.join(tmp, 'update.dmg');
  const r = await fetch(u.asset, { headers: { 'user-agent': 'OpenMinutes' } });
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  fs.writeFileSync(dmg, Buffer.from(await r.arrayBuffer()));
  const mnt = path.join(tmp, 'mnt');
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mnt, dmg]);
  const staged = `${APP}.new`;
  try {
    fs.rmSync(staged, { recursive: true, force: true });
    const src = path.join(mnt, 'OpenMinutes.app');
    execFileSync('codesign', ['--verify', '--deep', src]);  // refuse a damaged download
    execFileSync('ditto', [src, staged]);
  } finally {
    execFileSync('hdiutil', ['detach', mnt, '-quiet']);
  }
  fs.renameSync(APP, path.join(tmp, 'old.app'));
  fs.renameSync(staged, APP);
  // the app is our parent: once it has quit, open the new one
  spawn('/bin/sh', ['-c', `while kill -0 ${process.ppid} 2>/dev/null; do sleep 0.3; done; open "${APP}"`], { detached: true, stdio: 'ignore' }).unref();
  setTimeout(() => { process.kill(process.ppid, 'SIGTERM'); process.exit(0); }, 300);
  return { installing: u.latest };
}
