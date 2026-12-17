import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, DB_PATH, RECORDINGS_DIR, DEFAULT_SETTINGS } from './config.js';

fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// a restore from backup is staged as restore-pending.db and swapped in here, before the database opens
const dbFile = process.env.OM_DB || DB_PATH;
const pending = `${DATA_DIR}/restore-pending.db`;
const restoredFrom = fs.existsSync(pending) && (fs.existsSync(`${pending}.json`) ? fs.readFileSync(`${pending}.json`, 'utf8') : '{}');
if (restoredFrom !== false) {
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true });
  fs.renameSync(pending, dbFile);
}

export const db = new DatabaseSync(dbFile);
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY, parent_id TEXT, title TEXT NOT NULL DEFAULT '', icon TEXT DEFAULT '',
  content TEXT NOT NULL DEFAULT '[]', kind TEXT NOT NULL DEFAULT 'page', position REAL DEFAULT 0,
  archived INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT DEFAULT 'medium', due TEXT, owner TEXT DEFAULT '', project TEXT DEFAULT '',
  jira TEXT DEFAULT '', meeting_id TEXT, notes TEXT DEFAULT '', position REAL DEFAULT 0,
  created_at TEXT, updated_at TEXT, done_at TEXT);
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, page_id TEXT, status TEXT NOT NULL,
  started_at TEXT, ended_at TEXT, source TEXT, app TEXT, event_id TEXT,
  attendees TEXT DEFAULT '[]', audio_dir TEXT, transcript TEXT DEFAULT '[]',
  speakers TEXT DEFAULT '{}', summary TEXT, progress TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS voices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT DEFAULT '', embedding TEXT NOT NULL,
  samples INTEGER DEFAULT 1, updated_at TEXT);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, title TEXT, start TEXT, end TEXT, all_day INTEGER, location TEXT,
  join_url TEXT, attendees TEXT, notes TEXT, organizer TEXT, account TEXT, source TEXT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(kind UNINDEXED, ref UNINDEXED, title, body, tokenize='unicode61');
`);

// [[links]] between pages, meetings, people and tasks (to_kind 'wiki' = a [[Name]] nothing matched yet)
db.exec(`CREATE TABLE IF NOT EXISTS links (from_kind TEXT NOT NULL, from_id TEXT NOT NULL, to_kind TEXT NOT NULL, to_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS links_from ON links(from_kind, from_id);
CREATE INDEX IF NOT EXISTS links_to ON links(to_kind, to_id);`);

try { db.exec('ALTER TABLE meetings ADD COLUMN language TEXT'); } catch {}  // per-meeting language override (added after v0.1)

// Languages to transcribe a meeting in: its own override, else the global setting
export const meetingLanguages = (m, settings) => (m?.language ? [m.language] : settings.languages?.length ? settings.languages : ['he', 'en']);

export const now = () => new Date().toISOString();
export const uid = () => randomUUID();

export function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) if (r.key in DEFAULT_SETTINGS) s[r.key] = JSON.parse(r.value);  // the table also holds internal keys (emb:<id>, outlook:last)
  return s;
}
export function setSettings(patch) {
  const st = db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(patch)) if (k in DEFAULT_SETTINGS) st.run(k, JSON.stringify(v));
  return getSettings();
}

// BlockNote JSON -> plain text, for search and AI context
export function blocksToText(blocks) {
  const out = [];
  const walk = (bs) => {
    for (const b of bs || []) {
      const c = Array.isArray(b.content) ? b.content.map((x) => x.text ?? (x.content || []).map((y) => y.text || '').join('')).join('') : '';
      if (c) out.push(c);
      if (b.content?.rows) for (const r of b.content.rows) out.push(r.cells.map((cell) => (Array.isArray(cell) ? cell : cell.content || []).map((x) => x.text || '').join('')).join(' | '));
      walk(b.children);
    }
  };
  walk(blocks);
  return out.join('\n');
}

export function index(kind, ref, title, body) {
  db.prepare('DELETE FROM search WHERE kind = ? AND ref = ?').run(kind, ref);
  db.prepare('INSERT INTO search(kind, ref, title, body) VALUES(?, ?, ?, ?)').run(kind, ref, title || '', body || '');
}
export function unindex(kind, ref) {
  db.prepare('DELETE FROM search WHERE kind = ? AND ref = ?').run(kind, ref);
}

export const parseMeeting = (m) => m && {
  ...m,
  attendees: JSON.parse(m.attendees || '[]'),
  transcript: JSON.parse(m.transcript || '[]'),
  speakers: JSON.parse(m.speakers || '{}'),
  summary: m.summary ? JSON.parse(m.summary) : null,
  progress: m.progress ? JSON.parse(m.progress) : null,
};

export const speakerName = (m, spk) => m.speakers?.[spk]?.name || (spk === 'me' ? 'Me' : `Speaker ${spk.replace('S', '')}`);
export function meetingText(m, timed = false) {
  return (m.transcript || []).map((s) => `${timed ? `[${Math.round(s.start)}s] ` : ''}${speakerName(m, s.speaker)}: ${s.text}`).join('\n');
}

// keep using the folder the user restored from (the old Mac's path may not exist here)
if (restoredFrom) { const { backupDir } = JSON.parse(restoredFrom); setSettings(backupDir ? { backupDir, setupDone: true } : { setupDone: true }); fs.rmSync(`${pending}.json`, { force: true }); }
