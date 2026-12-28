// Backups: a daily snapshot of the database (tasks, pages, meetings, transcripts, summaries, voices) into a folder
// the user picks, usually one that syncs (Google Drive, iCloud Drive, OneDrive, Dropbox). Recordings are not copied.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { db, getSettings, setSettings } from './db.js';
import { DATA_DIR } from './config.js';
import { driveStatus, uploadBackup } from './gdrive.js';

const KEEP = 7;
const DAY = 24 * 3600e3;
// renamed from OpenMinutes: move an existing backup folder over the first time it is used
const folder = (dir) => {
  const now = path.join(dir, 'Minuty Backups'), old = path.join(dir, 'OpenMinutes Backups');
  if (!fs.existsSync(now) && fs.existsSync(old)) try { fs.renameSync(old, now); } catch { return old; }
  return now;
};
export const PENDING_RESTORE = path.join(DATA_DIR, 'restore-pending.db');

export function listBackups(dir = getSettings().backupDir) {
  if (!dir || !fs.existsSync(folder(dir))) return [];
  return fs.readdirSync(folder(dir)).filter((f) => /^openminutes-.*\.db$/.test(f)).sort().reverse()
    .map((f) => { const p = path.join(folder(dir), f); return { file: p, name: f, size: fs.statSync(p).size, at: fs.statSync(p).mtime.toISOString() }; });
}

export function backupNow() {
  const dir = getSettings().backupDir;
  if (!dir) throw new Error('Choose a backup folder first');
  fs.mkdirSync(folder(dir), { recursive: true });
  const dest = path.join(folder(dir), `openminutes-${new Date().toISOString().slice(0, 10)}.db`);
  fs.rmSync(dest, { force: true });
  db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);  // consistent snapshot while the app keeps running
  for (const old of listBackups(dir).slice(KEEP)) fs.rmSync(old.file, { force: true });
  setSettings({ lastBackupAt: new Date().toISOString() });
  return { file: dest, at: getSettings().lastBackupAt };
}

// Native folder picker (the server runs on the user's Mac, so this dialog shows on their screen).
export function chooseFolder(prompt = 'Choose where Minuty keeps its backups') {
  return new Promise((res) => execFile('osascript', ['-e', `POSIX path of (choose folder with prompt "${prompt}")`],
    (e, out) => res(e ? null : out.trim().replace(/\/$/, ''))));
}

// Restore replaces the database: stage the file, then exit so the app restarts the server, which swaps it in.
// backupDir: the folder to keep backing up to afterwards ('' keeps the restored database's own setting)
export function restore(file, backupDir = path.dirname(path.dirname(file))) {
  if (!/^openminutes-.*\.db$/.test(path.basename(file)) || !fs.existsSync(file)) throw new Error('Not a Minuty backup');
  fs.writeFileSync(`${PENDING_RESTORE}.json`, JSON.stringify({ backupDir }));
  fs.copyFileSync(file, PENDING_RESTORE);
  setTimeout(() => process.exit(0), 300);
  return { restarting: true };
}

export function startBackups() {
  const tick = () => {
    const s = getSettings();
    if (s.backupDir && Date.now() - Date.parse(s.lastBackupAt || 0) > DAY) {
      try { backupNow(); } catch (e) { console.error('backup failed:', e.message); }
    }
    const d = driveStatus();
    if (d.connected && Date.now() - Date.parse(d.lastUploadAt || 0) > DAY) uploadBackup().catch((e) => console.error('drive backup failed:', e.message));
  };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 3600e3).unref();
}
