import http from 'node:http';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { PORT, WEB_DIST, RECORDINGS_DIR } from './config.js';
import { db, now, uid, getSettings, setSettings, blocksToText, index, unindex, parseMeeting, meetingText } from './db.js';
import { bus } from './bus.js';
import { liveLines } from './live.js';
import { listBackups, backupNow, chooseFolder, restore, startBackups } from './backup.js';
import { setupStatus, downloadModels, installEngine, installClaude, installLocalAI, loginClaude, requestPermission, connectAgents, refreshAgents } from './setup.js';
import { getMeeting, updateMeeting, runProcessing, summarizeMeeting, renameSpeaker, createMeeting, mergeMeetings, indexMeeting } from './meetings.js';
import { startRecording, stopRecording, togglePause, status, startWatcher, shutdown } from './recorder.js';
import { syncCalendar, listEvents, parseEvent, eventKit } from './calendar.js';
import { ask } from './ai.js';
import { saveLinksForPage, saveLinks, resolveOrCreate, backlinks, suggest, listPeople, getPerson, journal, appendToJournal, graph, exportMarkdown } from './links.js';
import { stopServers } from './whisper.js';
import { checkUpdate, installUpdate } from './update.js';
import { driveStatus, connect as driveConnect, callback as driveCallback, disconnect as driveDisconnect, listDriveBackups, uploadBackup, restoreFromDrive } from './gdrive.js';
import { listJobs } from './jobs.js';

const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok, bad) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => { const b = Buffer.concat(chunks); ok(b); });
  req.on('error', bad);
});
const TASK_FIELDS = ['title', 'status', 'priority', 'due', 'owner', 'project', 'jira', 'meeting_id', 'notes', 'position'];
const PAGE_FIELDS = ['title', 'icon', 'content', 'parent_id', 'position', 'archived'];

function patchRow(table, id, body, fields) {
  const cols = Object.keys(body).filter((k) => fields.includes(k));
  if (!cols.length) return;
  const vals = cols.map((c) => (typeof body[c] === 'object' && body[c] !== null ? JSON.stringify(body[c]) : body[c]));
  db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
}
const indexTask = (t) => index('task', t.id, t.title, `${t.notes || ''} ${t.project || ''} ${t.owner || ''} ${t.jira || ''}`);

// ---- recording
route('GET', '/api/status', () => status());
route('POST', '/api/record/start', (_p, b) => startRecording({ source: 'manual', continueOf: b?.continueOf }));
route('POST', '/api/record/stop', () => stopRecording());
route('POST', '/api/record/pause', () => togglePause());
route('POST', '/api/record/toggle', () => (status().recording ? stopRecording() : startRecording({ source: 'manual' })));

// ---- meetings
route('GET', '/api/meetings', () => db.prepare(`SELECT id, title, status, started_at, ended_at, app, source, attendees, progress, page_id,
  json_extract(summary, '$.summary') AS gist FROM meetings ORDER BY started_at DESC LIMIT 300`).all()
  .map((m) => ({ ...m, attendees: JSON.parse(m.attendees || '[]'), progress: m.progress && JSON.parse(m.progress) })));
route('GET', '/api/meetings/:id/live', (p) => liveLines(p.id));
route('GET', '/api/meetings/:id', (p) => getMeeting(p.id) || [404, { error: 'not found' }]);
route('PATCH', '/api/meetings/:id', (p, b) => {
  if (b.title) db.prepare('UPDATE pages SET title = ? WHERE id = (SELECT page_id FROM meetings WHERE id = ?)').run(b.title, p.id);
  const allowed = Object.fromEntries(Object.entries(b).filter(([k]) => ['title', 'summary', 'transcript', 'language'].includes(k)));
  const m = updateMeeting(p.id, allowed);
  if (m && b.title) indexMeeting(m);
  return m;
});
route('DELETE', '/api/meetings/:id', (p) => {
  const m = getMeeting(p.id);
  if (m?.audio_dir?.startsWith(RECORDINGS_DIR)) fs.rmSync(m.audio_dir, { recursive: true, force: true });
  db.prepare('DELETE FROM pages WHERE id = ?').run(m?.page_id);
  db.prepare('DELETE FROM meetings WHERE id = ?').run(p.id);
  db.prepare('DELETE FROM settings WHERE key = ?').run(`emb:${p.id}`);
  unindex('meeting', p.id);
  bus.emit('meeting', { id: p.id, deleted: true });
  bus.emit('pages');
  return { ok: true };
});
route('POST', '/api/meetings/merge', (p, b) => mergeMeetings(b.ids || []) || [400, { error: 'need ids' }]);
route('POST', '/api/meetings/:id/reprocess', (p) => { runProcessing(p.id); return { ok: true }; });
route('POST', '/api/meetings/:id/resummarize', async (p) => { await summarizeMeeting(p.id); return getMeeting(p.id); });
route('POST', '/api/meetings/:id/speakers', (p, b) => (getMeeting(p.id) ? renameSpeaker(p.id, b.speaker, b) : [404, { error: 'not found' }]));
route('POST', '/api/meetings/:id/tasks', (p, b) => {
  const m = getMeeting(p.id);
  if (!m) return [404, { error: 'not found' }];
  const items = b.items || m.summary?.action_items || [];
  return items.map((a) => createTask({ title: a.task, owner: a.owner || '', due: a.due || null, meeting_id: p.id, project: b.project || '' }));
});
route('POST', '/api/meetings/upload', async (_p, body, req) => {
  const name = decodeURIComponent(req.headers['x-filename'] || 'upload.m4a');
  const startedAt = new Date().toISOString();
  const dir = path.join(RECORDINGS_DIR, `upload-${startedAt.replace(/[:.]/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `orig${path.extname(name) || '.m4a'}`), body);
  // treat uploads as the "system" channel so the speakers get separated
  const { execFileSync } = await import('node:child_process');
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', path.join(dir, `orig${path.extname(name) || '.m4a'}`), path.join(dir, 'system.wav')]);
  const m = createMeeting({ title: name.replace(/\.[^.]+$/, ''), source: 'upload', audioDir: dir });
  updateMeeting(m.id, { status: 'processing', ended_at: startedAt });
  runProcessing(m.id);
  return getMeeting(m.id);
}, true);
route('GET', '/api/meetings/:id/audio/:ch', (p, _b, req, res) => {
  const m = getMeeting(p.id);
  const f = path.join(m?.audio_dir || '', p.ch === 'mic' ? 'mic16.wav' : 'system16.wav');
  if (!m || !fs.existsSync(f)) return [404, { error: 'no audio' }];
  const size = fs.statSync(f).size;
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = +range[1], end = range[2] ? +range[2] : size - 1;
    res.writeHead(206, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    fs.createReadStream(f, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': size });
    fs.createReadStream(f).pipe(res);
  }
  return null;
});

// ---- tasks
function createTask(b) {
  const id = uid(), t = now();
  const pos = db.prepare('SELECT COALESCE(MIN(position), 0) - 1 AS p FROM tasks').get().p;
  db.prepare(`INSERT INTO tasks(id, title, status, priority, due, owner, project, jira, meeting_id, notes, position, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, b.title || 'Untitled', b.status || 'todo', b.priority || 'medium', b.due || null,
    b.owner || '', b.project || '', b.jira || '', b.meeting_id || null, b.notes || '', b.position ?? pos, t, t);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  indexTask(task);
  bus.emit('tasks');
  return task;
}
route('GET', '/api/tasks', () => db.prepare(`SELECT t.*, m.title AS meeting_title FROM tasks t LEFT JOIN meetings m ON m.id = t.meeting_id
  ORDER BY t.position, t.created_at DESC`).all());
route('POST', '/api/tasks', (_p, b) => createTask(b));
route('PATCH', '/api/tasks/:id', (p, b) => {
  if (b.status) db.prepare("UPDATE tasks SET done_at = CASE WHEN ? = 'done' THEN COALESCE(done_at, ?) ELSE NULL END WHERE id = ?").run(b.status, now(), p.id);
  patchRow('tasks', p.id, b, TASK_FIELDS);
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(p.id);
  if (!t) return [404, { error: 'not found' }];
  indexTask(t);
  bus.emit('tasks');
  return t;
});
route('DELETE', '/api/tasks/:id', (p) => { db.prepare('DELETE FROM tasks WHERE id = ?').run(p.id); unindex('task', p.id); bus.emit('tasks'); return { ok: true }; });

// ---- pages
route('GET', '/api/pages', () => db.prepare("SELECT id, parent_id, title, icon, kind, position, updated_at FROM pages WHERE archived = 0 AND kind = 'page' ORDER BY position, created_at").all());
route('GET', '/api/pages/:id', (p) => {
  const pg = db.prepare('SELECT * FROM pages WHERE id = ?').get(p.id);
  return pg ? { ...pg, content: JSON.parse(pg.content) } : [404, { error: 'not found' }];
});
route('POST', '/api/pages', (_p, b) => {
  const id = uid(), t = now();
  db.prepare('INSERT INTO pages(id, parent_id, title, icon, content, kind, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, b.parent_id || null, b.title || '', b.icon || '', JSON.stringify(b.content || []), 'page', t, t);
  index('page', id, b.title, blocksToText(b.content));
  saveLinks('page', id, b.content || []);
  bus.emit('pages');
  return { id };
});
route('PATCH', '/api/pages/:id', (p, b) => {
  patchRow('pages', p.id, b, PAGE_FIELDS);
  const pg = db.prepare('SELECT * FROM pages WHERE id = ?').get(p.id);
  if (pg && (pg.kind === 'page' || pg.kind === 'journal')) index('page', pg.id, pg.title, blocksToText(JSON.parse(pg.content)));
  if (pg && 'content' in b) saveLinksForPage(pg);
  if ('title' in b || 'icon' in b || 'parent_id' in b || 'archived' in b) bus.emit('pages');
  return { ok: true, updated_at: pg?.updated_at };
});
route('DELETE', '/api/pages/:id', (p) => {
  const ids = [p.id];
  for (let i = 0; i < ids.length; i++) for (const c of db.prepare('SELECT id FROM pages WHERE parent_id = ?').all(ids[i])) ids.push(c.id);
  for (const id of ids) { db.prepare('UPDATE pages SET archived = 1 WHERE id = ?').run(id); unindex('page', id); }
  bus.emit('pages');
  return { ok: true };
});

// ---- calendar
route('GET', '/api/calendar', (_p, _b, req) => {
  const u = new URL(req.url, 'http://x');
  const from = u.searchParams.get('from') || new Date(Date.now() - 86400e3).toISOString();
  const to = u.searchParams.get('to') || new Date(Date.now() + 7 * 86400e3).toISOString();
  const evs = listEvents(from, to);
  const byEvent = new Map(db.prepare('SELECT id, event_id, status FROM meetings WHERE event_id IS NOT NULL').all().map((m) => [m.event_id, m]));
  return evs.map((e) => ({ ...e, meeting: byEvent.get(e.id) || null }));
});
route('POST', '/api/calendar/sync', (_p, b) => syncCalendar(getSettings(), 21, { force: b?.force !== false }).then((r) => (console.log('calendar sync', r), r)));  // force:false skips the slow Outlook-via-Claude refresh
route('GET', '/api/people', () => {
  const people = new Map();
  for (const e of db.prepare('SELECT attendees FROM events').all().map(parseEvent))
    for (const a of e.attendees) if (!a.room && (a.name || a.email)) people.set((a.email || a.name).toLowerCase(), { name: a.name || a.email, email: a.email });
  for (const v of db.prepare('SELECT name, email FROM voices').all()) people.set((v.email || v.name).toLowerCase(), { ...v, voice: true });
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
});

// ---- search + AI
const ftsQuery = (q) => q.split(/\s+/).filter(Boolean).map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
route('GET', '/api/search', (_p, _b, req) => {
  const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
  if (!q.trim()) return [];
  const ql = q.trim().toLowerCase();
  const ppl = listPeople().filter((p) => p.name.toLowerCase().includes(ql) || p.email.includes(ql)).slice(0, 5)
    .map((p) => ({ kind: 'person', ref: p.name, title: p.name, snippet: `${p.meetings} meeting${p.meetings === 1 ? '' : 's'}${p.open_tasks ? `, ${p.open_tasks} open tasks` : ''}` }));
  return [...ppl, ...db.prepare(`SELECT kind, ref, title, snippet(search, 3, char(2), char(3), '…', 12) AS snippet FROM search WHERE search MATCH ? ORDER BY rank LIMIT 30`).all(ftsQuery(q))];
});
route('POST', '/api/ask', async (_p, b) => {
  const hits = b.question ? db.prepare('SELECT kind, ref, title FROM search WHERE search MATCH ? ORDER BY rank LIMIT 8').all(
    b.question.split(/\s+/).filter((w) => w.length > 2).map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ') || '""') : [];
  const recent = db.prepare("SELECT id FROM meetings WHERE status = 'ready' ORDER BY started_at DESC LIMIT 3").all().map((m) => ({ kind: 'meeting', ref: m.id }));
  const seen = new Set(), parts = [];
  for (const h of [...hits, ...recent]) {
    if (seen.has(h.kind + h.ref)) continue;
    seen.add(h.kind + h.ref);
    if (h.kind === 'meeting') { const m = getMeeting(h.ref); if (m) parts.push(`## Meeting: ${m.title} (${m.started_at?.slice(0, 10)})\nSummary: ${m.summary?.summary || ''}\n${meetingText(m).slice(0, 12000)}`); }
    else if (h.kind === 'page') { const pg = db.prepare('SELECT title, content FROM pages WHERE id = ?').get(h.ref); if (pg) parts.push(`## Page: ${pg.title}\n${blocksToText(JSON.parse(pg.content)).slice(0, 6000)}`); }
  }
  const open = db.prepare("SELECT title, status, owner, due, project FROM tasks WHERE status != 'done' ORDER BY due IS NULL, due LIMIT 80").all();
  parts.push(`## Open tasks\n${open.map((t) => `- [${t.status}] ${t.title}${t.owner ? ` (@${t.owner})` : ''}${t.due ? ` due ${t.due}` : ''}`).join('\n')}`);
  return { answer: await ask(b.question, parts.join('\n\n'), getSettings()) };
});

route('GET', '/api/settings', () => getSettings());
route('GET', '/api/jobs', () => listJobs());
// setup watches for a copied calendar link; only an ICS-looking URL ever leaves the clipboard
route('GET', '/api/clipboard/calendar-link', () => new Promise((ok) => execFile('pbpaste', (e, out) => {
  const m = String(out || '').trim().match(/^(https:\/\/|webcal:\/\/)\S+(\.ics|\/ical\/\S+|calendar\.ics\S*)$/i);
  ok({ url: m ? m[0].replace(/^webcal:/i, 'https:') : '' });
})));
route('POST', '/api/open', (_p, b) => {
  if (!/^(https:\/\/|x-apple\.systempreferences:)/.test(b?.url || '')) return [400, { error: 'only web pages and System Settings' }];
  execFile('open', [b.url]);
  return { ok: true };
});
route('GET', '/api/calendars', async () => [...new Set((await eventKit(30)).events?.map((e) => `${e.account}/${e.calendar}`) || [])].sort());
route('GET', '/api/setup', () => setupStatus());
route('POST', '/api/setup/models', () => downloadModels());
route('POST', '/api/setup/engine', () => installEngine());
route('POST', '/api/setup/claude/install', () => installClaude());
route('POST', '/api/setup/local-ai/install', () => installLocalAI());
route('POST', '/api/setup/claude/login', () => loginClaude());
route('POST', '/api/setup/permission/:kind', (p) => requestPermission(p.kind));
// Google / Outlook / Exchange calendars: add the account in macOS Internet Accounts, EventKit then reads it.
route('POST', '/api/setup/open-accounts', async () => {
  const { execFile } = await import('node:child_process');
  execFile('open', ['x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension']);
  return { ok: true };
});
route('GET', '/api/backup', (_p, _b, req) => {
  const dir = new URL(req.url, 'http://x').searchParams.get('dir') || getSettings().backupDir;
  return { dir, lastBackupAt: getSettings().lastBackupAt, backups: listBackups(dir) };
});
// save:true makes the chosen folder the backup folder; without it the folder is only scanned (restore on a new Mac)
route('POST', '/api/backup/choose', async (_p, b) => {
  const dir = await chooseFolder();
  if (!dir) return { cancelled: true };
  if (b?.save) setSettings({ backupDir: dir });
  return { dir, backups: listBackups(dir) };
});
route('POST', '/api/backup/now', () => backupNow());
route('POST', '/api/backup/restore', (_p, b) => restore(b?.file));
route('POST', '/api/setup/agents', () => connectAgents());
route('POST', '/api/setup/done', () => { setSettings({ setupDone: true }); return { ok: true }; });
route('PATCH', '/api/settings', (_p, b) => {
  const s = setSettings(b);
  if ('hiddenCalendars' in b) syncCalendar(s).catch(() => {});
  return s;
});
route('GET', '/api/update', (_p, _b, req) => checkUpdate(new URL(req.url, 'http://x').searchParams.has('force')));
route('POST', '/api/update/install', () => installUpdate());
route('GET', '/api/gdrive', async () => ({ ...driveStatus(), backups: await listDriveBackups().catch(() => []) }));
route('POST', '/api/gdrive/connect', () => driveConnect());
route('GET', '/api/gdrive/callback', async (_p, _b, req, res) => { await driveCallback(new URL(req.url, 'http://x'), res); return null; });
route('POST', '/api/gdrive/disconnect', () => driveDisconnect());
route('POST', '/api/gdrive/backup', () => uploadBackup());
route('POST', '/api/gdrive/restore', (_p, b) => restoreFromDrive(b?.id));

// ---- second brain: links, backlinks, people, journal, graph, Markdown export (server/src/links.js)
const qp = (req, k) => new URL(req.url, 'http://x').searchParams.get(k) || '';
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
route('GET', '/api/links/suggest', (_p, _b, req) => suggest(qp(req, 'q')));
route('POST', '/api/links/resolve', (_p, b) => resolveOrCreate(b?.name));
route('GET', '/api/backlinks/:kind/:id', (p) => backlinks(p.kind, dec(p.id)) || [404, { error: 'not found' }]);
route('GET', '/api/persons', () => listPeople());
route('GET', '/api/persons/:name', (p) => getPerson(dec(p.name)) || [404, { error: 'not found' }]);
route('GET', '/api/journal/:date', (p) => journal(p.date));
route('POST', '/api/journal/append', (_p, b) => appendToJournal(b?.blocks || String(b?.text || '').split('\n').filter((l) => l.trim())
  .map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l, styles: {} }] })), b?.date || 'today'));
route('GET', '/api/graph', () => graph());
// dir in the body is for tests and agents; the app asks with the native folder dialog
route('POST', '/api/export/markdown', async (_p, b) => {
  const dir = b?.dir || await chooseFolder('Choose a folder for the Markdown export (it opens in Obsidian as a vault)');
  return dir ? exportMarkdown(dir) : { cancelled: true };
});

// ---- server
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // agents (the MCP server, scripts) use node's fetch; the app window does not: log what agents do
  if (url.pathname.startsWith('/api/') && /^node/i.test(req.headers['user-agent'] || '')) console.log('agent', req.method, url.pathname + url.search, new Date().toISOString());
  if (req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.origin)) return json(res, 403, { error: 'forbidden origin' });
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (type) => (data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
    const handlers = Object.fromEntries(['status', 'meeting', 'tasks', 'pages', 'toast', 'live', 'setup', 'update', 'jobs'].map((t) => [t, send(t)]));
    for (const [t, h] of Object.entries(handlers)) bus.on(t, h);
    handlers.status(status());
    const ka = setInterval(() => res.write(': ka\n\n'), 20000);
    req.on('close', () => { clearInterval(ka); for (const [t, h] of Object.entries(handlers)) bus.off(t, h); });
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    for (const r of routes) {
      const m = r.method === req.method && r.re.exec(url.pathname);
      if (!m) continue;
      try {
        const raw = await readBody(req);
        const body = r.fn.length >= 2 && raw.length && (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : raw.length ? raw : {};
        const out = await r.fn(m.groups || {}, body, req, res);
        if (out === null) return;
        if (Array.isArray(out) && typeof out[0] === 'number') return json(res, out[0], out[1]);
        return json(res, 200, out);
      } catch (e) {
        console.error(e);
        return json(res, 500, { error: String(e.message || e) });
      }
    }
    return json(res, 404, { error: 'no route' });
  }
  let f = path.join(WEB_DIST, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(WEB_DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(WEB_DIST, 'index.html');
  if (!fs.existsSync(f)) return json(res, 503, { error: 'web app not built: cd web && npm run build' });
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

// meetings interrupted by a crash/restart: their audio is on disk, so process them
// resume work cut off by a quit or crash (an interrupted child marks its meeting failed with 'processing stopped')
for (const m of db.prepare("SELECT id FROM meetings WHERE status IN ('recording', 'processing') OR (status = 'failed' AND error LIKE 'processing stopped%')").all()) runProcessing(m.id);

server.listen(PORT, '127.0.0.1', () => console.log(`Minuty on http://localhost:${PORT}`));
if (!process.env.OM_NO_WATCH) { startBackups(); refreshAgents().catch(() => {}); }
// OM_NO_WATCH (tests): no mic watcher and no background calendar sync
if (!process.env.OM_NO_WATCH) {
  startWatcher();
  syncCalendar(getSettings()).then((s) => console.log('calendar', s)).catch(() => {});
  setInterval(() => syncCalendar(getSettings()).catch(() => {}), 10 * 60e3).unref();
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { shutdown(); stopServers(); setTimeout(() => process.exit(0), 1500); });
