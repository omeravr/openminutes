// Google Drive backups: sign in once in the browser, then the daily snapshot is uploaded to an "Minuty Backups"
// folder in the user's Drive. Scope drive.file: the app only sees files it created itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { db, getSettings, setSettings } from './db.js';
import { ROOT, DATA_DIR, PORT } from './config.js';
import { bus } from './bus.js';
import { restore } from './backup.js';
import { job } from './jobs.js';

const KEEP = 14;
const FOLDER = 'Minuty Backups';
const TOKEN_FILE = path.join(DATA_DIR, 'google-token.json');  // outside the database, so it never lands in a backup
const REDIRECT = `http://127.0.0.1:${PORT}/api/gdrive/callback`;
const DRIVE = 'https://www.googleapis.com/drive/v3';

// OAuth client of type "Desktop app": release.sh bundles it from CI secrets; dev checkouts keep google-client.json in the repo root
function client() {
  const f = path.join(ROOT, 'google-client.json');
  const c = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  const id = process.env.OM_GOOGLE_CLIENT_ID || c.client_id || c.installed?.client_id;
  const secret = process.env.OM_GOOGLE_CLIENT_SECRET || c.client_secret || c.installed?.client_secret;
  if (!id || !secret) throw new Error('Google sign-in is not configured in this build');
  return { id, secret };
}

const readToken = () => (fs.existsSync(TOKEN_FILE) ? JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')) : null);
const writeToken = (t) => fs.writeFileSync(TOKEN_FILE, JSON.stringify(t), { mode: 0o600 });

export function driveStatus() {
  let configured = true;
  try { client(); } catch { configured = false; }
  const t = readToken();
  return { configured, connected: !!t?.refresh_token, email: t?.email || '', lastUploadAt: getSettings().lastDriveBackupAt || '' };
}

let pending = null;  // { state, verifier } of the sign-in in progress
export function connect() {
  const { id } = client();
  const verifier = crypto.randomBytes(32).toString('base64url');
  pending = { state: crypto.randomBytes(16).toString('hex'), verifier };
  const q = new URLSearchParams({
    client_id: id, redirect_uri: REDIRECT, response_type: 'code', access_type: 'offline', prompt: 'consent',
    scope: 'https://www.googleapis.com/auth/drive.file', state: pending.state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  execFile('open', [`https://accounts.google.com/o/oauth2/v2/auth?${q}`]);
  return { opening: true };
}

async function tokenRequest(params) {
  const { id, secret } = client();
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: id, client_secret: secret, ...params }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || `Google sign-in failed (${r.status})`);
  return j;
}

const page = (res, msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8"><title>Minuty</title><body style="font:16px -apple-system;display:grid;place-items:center;height:90vh"><div>${msg}</div>`); };

export async function callback(url, res) {
  const code = url.searchParams.get('code');
  if (!pending || url.searchParams.get('state') !== pending.state || !code) return page(res, 'Sign-in link expired. Click Connect in Minuty again.');
  try {
    const t = await tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: REDIRECT, code_verifier: pending.verifier });
    if (!t.scope?.includes('drive.file')) return page(res, 'Google Drive access was not allowed. Click Connect in Minuty again and tick the Google Drive box.');
    access = { token: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
    const me = await fetch(`${DRIVE}/about?fields=user(emailAddress)`, { headers: { authorization: `Bearer ${t.access_token}` } }).then((r) => r.json()).catch(() => ({}));
    const email = me.user?.emailAddress || '';
    writeToken({ refresh_token: t.refresh_token, email });
    pending = null;
    bus.emit('setup', { drive: true });
    page(res, `Google Drive connected (${email}). You can close this tab and go back to Minuty.`);
    uploadBackup().catch((e) => console.error('drive backup failed:', e.message));
  } catch (e) {
    page(res, `Could not connect Google Drive: ${e.message}`);
  }
}

export function disconnect() {
  const t = readToken();
  fs.rmSync(TOKEN_FILE, { force: true });
  if (t?.refresh_token) fetch(`https://oauth2.googleapis.com/revoke?token=${t.refresh_token}`, { method: 'POST' }).catch(() => {});
  return { connected: false };
}

let access = { token: '', exp: 0 };
async function auth() {
  const t = readToken();
  if (!t?.refresh_token) throw new Error('Google Drive is not connected');
  if (Date.now() > access.exp) {
    const r = await tokenRequest({ refresh_token: t.refresh_token, grant_type: 'refresh_token' });
    access = { token: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000 };
  }
  return { authorization: `Bearer ${access.token}` };
}

async function drive(pathq, opts = {}) {
  const r = await fetch(pathq.startsWith('http') ? pathq : DRIVE + pathq, { ...opts, headers: { ...(await auth()), ...opts.headers } });
  if (!r.ok) throw new Error(`Google Drive: ${(await r.json().catch(() => ({}))).error?.message || r.status}`);
  return r;
}

async function folderId() {
  const q = encodeURIComponent(`name = '${FOLDER}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  const found = (await (await drive(`/files?q=${q}&fields=files(id)`)).json()).files[0];
  if (found) return found.id;
  // renamed from OpenMinutes: reuse and rename the old folder so earlier backups stay listed
  const oq = encodeURIComponent(`name = 'OpenMinutes Backups' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  const old = (await (await drive(`/files?q=${oq}&fields=files(id)`)).json()).files[0];
  if (old) {
    await drive(`/files/${old.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: FOLDER }) });
    return old.id;
  }
  const r = await drive('/files?fields=id', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) });
  return (await r.json()).id;
}

export async function listDriveBackups() {
  if (!readToken()) return [];
  const q = encodeURIComponent(`'${await folderId()}' in parents and trashed = false and name contains 'openminutes-'`);
  const r = await drive(`/files?q=${q}&orderBy=createdTime desc&fields=files(id,name,size,createdTime)&pageSize=100`);
  return (await r.json()).files.map((f) => ({ id: f.id, name: f.name, size: Number(f.size || 0), at: f.createdTime }));
}

export async function uploadBackup() {
  return job('drive', 'Backing up to Google Drive', uploadBackupNow);
}

async function uploadBackupNow() {
  const parent = await folderId();
  const name = `openminutes-${new Date().toISOString().slice(0, 10)}.db`;
  const snap = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'om-drive-')), name);
  db.exec(`VACUUM INTO '${snap.replaceAll("'", "''")}'`);
  try {
    const start = await drive('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, parents: [parent] }),
    });
    await drive(start.headers.get('location'), { method: 'PUT', body: fs.readFileSync(snap) });
  } finally {
    fs.rmSync(path.dirname(snap), { recursive: true, force: true });
  }
  // one per day is enough: drop older copies with today's name, and anything past the newest KEEP
  const all = await listDriveBackups();
  const extra = [...all.filter((f, i) => f.name === name && i > 0), ...all.slice(KEEP)];
  for (const f of extra) await drive(`/files/${f.id}`, { method: 'DELETE' }).catch(() => {});
  setSettings({ lastDriveBackupAt: new Date().toISOString() });
  return { name, at: getSettings().lastDriveBackupAt };
}

export async function restoreFromDrive(id) {
  return job('drive-restore', 'Restoring from Google Drive', () => restoreDrive(id));
}

async function restoreDrive(id) {
  const f = (await listDriveBackups()).find((x) => x.id === id);
  if (!f) throw new Error('Backup not found in Google Drive');
  const r = await drive(`/files/${id}?alt=media`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'om-drive-')), f.name);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return restore(file, '');
}
