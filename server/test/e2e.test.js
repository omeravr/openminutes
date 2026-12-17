// End-to-end: spawns a throwaway server (own port, temp DB) and drives the HTTP API, the MCP server,
// the live transcript and the ICS parser. Needs afconvert, whisper-server and the models in ~/.cache/openminutes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';

const here = path.dirname(fileURLToPath(import.meta.url));
// a free port, never a fixed one: anything already listening (the real app, a dev proxy in front of it) must not get our writes
const PORT = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const BASE = `http://127.0.0.1:${PORT}/api`;
const TMP = path.join(os.homedir(), 'tmp/dn-e2e', `run-${process.pid}`);
const SRV = path.join(TMP, 'server');
const FIXTURE = path.join(here, 'fixtures/system.wav');

// in-process modules (live.js, calendar.js) open their own DB: point it at the temp dir before importing them
process.env.OM_DATA = path.join(TMP, 'inproc');
process.env.OM_DB = path.join(TMP, 'inproc/t.db');
process.env.OM_NO_WATCH = '1';

let server, log = '';
const claudeOk = (() => { try { execFileSync('claude', ['--version'], { stdio: 'ignore', timeout: 20000 }); return true; } catch { return false; } })();

async function api(p, method = 'GET', body, headers = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(BASE + p, { method, headers: body && !raw ? { 'content-type': 'application/json', ...headers } : headers, body: body && !raw ? JSON.stringify(body) : body });
  const j = await r.json();
  return Object.assign(j ?? {}, { _status: r.status });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n--- server log ---\n${log.slice(-3000)}`);
    await sleep(500);
  }
}
const upload = (name) => api('/meetings/upload', 'POST', new Uint8Array(fs.readFileSync(FIXTURE)), { 'x-filename': encodeURIComponent(name) });
const settled = (id) => waitFor(async () => { const m = await api(`/meetings/${id}`); return !['recording', 'processing'].includes(m.status) && m; }, 240000, `meeting ${id}`);
function assertProcessed(m) {
  assert.ok(m.transcript.length > 0, `no transcript: ${m.error}`);
  if (claudeOk) assert.equal(m.status, 'ready', m.error);
  else assert.equal(m.status, 'failed');  // summary failed, transcript kept
}

before(async () => {
  fs.mkdirSync(SRV, { recursive: true });
  server = spawn(process.execPath, [path.join(here, '../src/index.js')], {
    env: { ...process.env, OM_PORT: String(PORT), OM_DATA: SRV, OM_DB: path.join(SRV, 't.db'), OM_NO_WATCH: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  // only our own child printing its listen line proves the port is ours
  await new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error(`server did not start\n${log}`)), 20000);
    server.on('exit', (c) => { clearTimeout(t); bad(new Error(`server exited (${c})\n${log}`)); });
    server.stdout.on('data', () => { if (log.includes(`localhost:${PORT}`)) { clearTimeout(t); ok(); } });
  });
});
after(async () => {
  server?.kill('SIGTERM');
  (await import('../src/whisper.js')).stopServers();  // live test starts whisper in this process
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('tasks: CRUD with quick fields', async () => {
  const t = await api('/tasks', 'POST', { title: 'Ship the zebrafish report', owner: 'Dana', due: '2026-12-20', priority: 'high', project: 'Apollo', status: 'doing' });
  assert.equal(t._status, 200);
  assert.deepEqual([t.owner, t.due, t.priority, t.project, t.status], ['Dana', '2026-12-20', 'high', 'Apollo', 'doing']);
  const d = await api('/tasks', 'POST', {});
  assert.deepEqual([d.title, d.status, d.priority, d.due], ['Untitled', 'todo', 'medium', null]);
  assert.ok(d.position < t.position, 'new tasks go on top');

  let u = await api(`/tasks/${t.id}`, 'PATCH', { status: 'done', due: null, owner: 'Avi', project: 'Zeus', priority: 'low' });
  assert.deepEqual([u.status, u.due, u.owner, u.project, u.priority], ['done', null, 'Avi', 'Zeus', 'low']);
  assert.ok(u.done_at);
  u = await api(`/tasks/${t.id}`, 'PATCH', { status: 'todo' });
  assert.equal(u.done_at, null);
  assert.ok((await api(`/tasks/${t.id}`, 'PATCH', { nope: 1, title: 'Ship the zebrafish report v2' })).title.endsWith('v2'));
  assert.equal((await api('/tasks/missing', 'PATCH', { title: 'x' }))._status, 404);

  assert.ok((await api('/tasks')).some((x) => x.id === t.id));
  assert.ok((await api('/search?q=zebrafish')).some((h) => h.kind === 'task' && h.ref === t.id));
  assert.ok((await api('/search?q=Zeus')).some((h) => h.ref === t.id), 'project is searchable');

  await api(`/tasks/${t.id}`, 'DELETE');
  await api(`/tasks/${d.id}`, 'DELETE');
  assert.ok(!(await api('/tasks')).some((x) => x.id === t.id));
  assert.deepEqual(await api('/search?q=zebrafish').then((r) => r.length), 0);
});

test('pages: CRUD, nesting, search, archive recursion', async () => {
  const content = [{ type: 'paragraph', content: [{ type: 'text', text: 'the platypus migration plan', styles: {} }] }];
  const root = await api('/pages', 'POST', { title: 'Root page', icon: 'R', content });
  const child = await api('/pages', 'POST', { title: 'Child', parent_id: root.id });
  const grand = await api('/pages', 'POST', { title: 'Grandchild', parent_id: child.id });
  assert.ok((await api('/search?q=platypus')).some((h) => h.kind === 'page' && h.ref === root.id), 'new page is searchable');

  const got = await api(`/pages/${root.id}`);
  assert.deepEqual([got.title, got.icon, got.content], ['Root page', 'R', content]);
  assert.equal((await api(`/pages/${grand.id}`)).parent_id, child.id);
  assert.equal((await api('/pages/nope'))._status, 404);

  const p = await api(`/pages/${child.id}`, 'PATCH', { title: 'Child renamed', content: [{ type: 'heading', content: [{ type: 'text', text: 'wombat notes' }] }] });
  assert.ok(p.ok && p.updated_at);
  assert.ok((await api('/search?q=wombat')).some((h) => h.ref === child.id));
  assert.ok((await api(`/pages/${child.id}`, 'PATCH', { archived: false })).ok, 'boolean field binds');

  await api(`/pages/${root.id}`, 'DELETE');
  const ids = (await api('/pages')).map((x) => x.id);
  for (const id of [root.id, child.id, grand.id]) assert.ok(!ids.includes(id), 'archived with its subtree');
  assert.equal((await api(`/pages/${grand.id}`)).archived, 1);
  assert.equal((await api('/search?q=platypus')).length, 0);
  assert.equal((await api('/search?q=wombat')).length, 0);
});

test('search: odd queries do not error', async () => {
  for (const q of ['"', '"" *', 'foo"', '(', 'a-b', '*', 'NEAR', 'שלום', 'ABC-123']) {
    const r = await api(`/search?q=${encodeURIComponent(q)}`);
    assert.ok(Array.isArray(r), `${q}: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(await api('/search?q=').then((r) => r.length), 0);
});

test('settings: get + patch, unknown keys ignored', async () => {
  const s = await api('/settings');
  assert.deepEqual(s.languages, ['he', 'en', 'ru', 'uk']);
  const n = await api('/settings', 'PATCH', { myName: 'Tester', summaryLanguage: 'he', bogus: 1 });
  assert.equal(n.myName, 'Tester');
  assert.equal(n.summaryLanguage, 'he');
  assert.ok(!('bogus' in n));
  await api('/settings', 'PATCH', { myName: '', summaryLanguage: 'en' });
});

test('calendar + people: listing shape', async () => {
  const db = new DatabaseSync(path.join(SRV, 't.db'));
  const start = new Date(Date.now() + 3600e3).toISOString(), end = new Date(Date.now() + 7200e3).toISOString();
  db.prepare('INSERT INTO events(id, title, start, end, all_day, location, join_url, attendees, notes, organizer, account, source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('ev-1', 'Planning', start, end, 0, 'Room 9', 'https://meet.google.com/abc-defg-hij', JSON.stringify([{ name: 'Noa Cohen', email: 'noa@example.com' }, { name: 'Room 9', email: 'r9@example.com', room: true }]), '', 'Noa Cohen', 'ICS', 'ics');
  db.prepare('INSERT INTO events(id, title, start, end, all_day, attendees, source) VALUES(?,?,?,?,?,?,?)').run('ev-allday', 'Holiday', start, end, 1, '[]', 'ics');
  db.close();
  const evs = await api('/calendar');
  assert.deepEqual(evs.map((e) => e.id), ['ev-1'], 'all-day events are not listed');
  const [e] = evs;
  assert.equal(e.all_day, false);
  assert.equal(e.join_url, 'https://meet.google.com/abc-defg-hij');
  assert.equal(e.meeting, null);
  assert.equal(e.attendees.length, 2);
  assert.equal((await api(`/calendar?from=${encodeURIComponent(end)}&to=${encodeURIComponent(new Date(Date.now() + 9e6).toISOString())}`)).length, 1, 'overlap at end');
  assert.equal((await api(`/calendar?from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z`)).length, 0);

  const people = await api('/people');
  assert.ok(people.some((p) => p.email === 'noa@example.com' && p.name === 'Noa Cohen'));
  assert.ok(!people.some((p) => p.name === 'Room 9'), 'rooms are not people');
});

test('calendar: ICS recurring events and join links', async () => {
  const { icsEvents, findJoinUrl } = await import('../src/calendar.js');
  const ical = createRequire(import.meta.url)('node-ical');
  const evs = icsEvents(ical.sync.parseFile(path.join(here, 'fixtures/calendar.ics')), 21, Date.parse('2026-12-01T12:00:00Z'));
  const weekly = evs.filter((e) => e.id.startsWith('weekly-sync@test:'));
  // Nov 30 is before the window, Dec 7 is an EXDATE, Dec 14 was moved to 12:00 local
  assert.deepEqual(weekly.map((e) => [e.title, e.start, e.end]), [
    ['Weekly sync (moved)', '2026-12-14T10:00:00.000Z', '2026-12-14T10:30:00.000Z'],
    ['Weekly sync', '2026-12-21T08:00:00.000Z', '2026-12-21T08:30:00.000Z'],
  ]);
  assert.deepEqual(weekly[1].attendees, [{ name: 'Dana Levi', email: 'dana@example.com', type: 1 }, { name: 'Room 9', email: 'room9@example.com', type: 2 }]);
  assert.equal(weekly[1].organizer, 'Dana Levi');
  assert.equal(new Set(evs.map((e) => e.id)).size, evs.length, 'ids are unique');
  assert.equal(evs.find((e) => e.title === 'Holiday').allDay, true);
  const vendor = evs.find((e) => e.title === 'Vendor call');
  assert.equal(findJoinUrl(vendor.url, vendor.location, vendor.notes), 'https://us02web.zoom.us/j/123456789?pwd=abc');
  assert.equal(findJoinUrl(weekly[1].url, weekly[1].location, weekly[1].notes), 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=x');

  assert.equal(findJoinUrl('', 'Join at <https://meet.google.com/abc-defg-hij> now'), 'https://meet.google.com/abc-defg-hij');
  assert.equal(findJoinUrl(null, 'Click https://acme.zoom.us/my/dana.'), 'https://acme.zoom.us/my/dana');
  assert.equal(findJoinUrl('https://teams.live.com/meet/9387?p=x'), 'https://teams.live.com/meet/9387?p=x');
  assert.equal(findJoinUrl('https://example.com/zoom', 'no link here'), '');
});

test('live: growing WAV produces live lines', { timeout: 150000 }, async () => {
  const { startLive, stopLive, liveLines } = await import('../src/live.js');
  const { bus } = await import('../src/bus.js');
  const dir = path.join(TMP, 'live');
  fs.mkdirSync(dir, { recursive: true });
  // fixture is 16 kHz mono int16; the recorder writes the call channel as 48 kHz stereo float32
  const src = fs.readFileSync(FIXTURE).subarray(44);
  const n = src.length / 2;
  const pcm = Buffer.alloc(n * 3 * 2 * 4);
  for (let i = 0; i < n; i++) {
    const v = src.readInt16LE(i * 2) / 32768;
    for (let k = 0; k < 6; k++) pcm.writeFloatLE(v, (i * 6 + k) * 4);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(0, 4); hdr.write('WAVE', 8); hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(3, 20); hdr.writeUInt16LE(2, 22); hdr.writeUInt32LE(48000, 24); hdr.writeUInt32LE(48000 * 8, 28);
  hdr.writeUInt16LE(8, 32); hdr.writeUInt16LE(32, 34); hdr.write('data', 36); hdr.writeUInt32LE(0, 40);
  const file = path.join(dir, 'system.wav');
  fs.writeFileSync(file, hdr);

  const events = [];
  const onLive = (e) => events.push(e);
  bus.on('live', onLive);
  startLive('live-test', dir);
  try {
    const sec = 48000 * 8;
    for (let o = 0; o < pcm.length; o += sec) { fs.appendFileSync(file, pcm.subarray(o, o + sec)); await sleep(150); }
    await waitFor(() => events.some((e) => /staging|ticket|thursday/i.test(e.line.text)) && events.some((e) => /[֐-׿]/.test(e.line.text)), 120000, 'live lines');
  } finally {
    stopLive('live-test');
    bus.off('live', onLive);
  }
  for (const { id, line } of events) {
    assert.equal(id, 'live-test');
    assert.equal(line.channel, 'system');
    assert.ok(line.end > line.start && line.end <= 43, JSON.stringify(line));
    assert.ok(['he', 'en', 'ru', 'uk'].includes(line.lang));
  }
  assert.ok(events.some((e) => e.line.lang === 'en') && events.some((e) => e.line.lang === 'he'));
  assert.equal(liveLines('live-test').length, events.length);
});

let meetingA;
test('meetings: upload, transcribe, speakers, tasks, language, delete', { timeout: 300000 }, async () => {
  const up = await upload('Fixture call.wav');
  assert.equal(up._status, 200, JSON.stringify(up));
  assert.equal(up.source, 'upload');
  assert.equal(up.title, 'Fixture call');
  const m = await settled(up.id);
  assertProcessed(m);
  meetingA = m;
  const langs = new Set(m.transcript.map((l) => l.lang)), spk = new Set(m.transcript.map((l) => l.speaker));
  assert.ok(langs.has('he') && langs.has('en'), [...langs].join());
  assert.ok(spk.size >= 2, [...spk].join());
  assert.ok(m.ended_at);
  assert.ok(!Object.keys(await api('/settings')).some((k) => k.includes(':')), 'internal keys leak into settings');
  assert.ok((await api('/meetings')).some((x) => x.id === m.id));
  assert.ok((await api('/search?q=staging')).some((h) => h.kind === 'meeting' && h.ref === m.id), 'transcript is searchable');

  // audio route serves the converted channel, with ranges
  const r = await fetch(`${BASE}/meetings/${m.id}/audio/system`, { headers: { range: 'bytes=0-3' } });
  assert.equal(r.status, 206);
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), 'RIFF');
  assert.equal((await api(`/meetings/${m.id}/audio/mic`))._status, 404);

  // naming a speaker learns a voice profile
  const spkId = m.transcript.find((l) => l.lang === 'en').speaker;
  const named = await api(`/meetings/${m.id}/speakers`, 'POST', { speaker: spkId, name: 'Yael Test', email: 'yael@example.com' });
  assert.equal(named.speakers[spkId].name, 'Yael Test');
  assert.ok((await api('/people')).some((p) => p.name === 'Yael Test' && p.voice), 'voice profile created');
  assert.equal((await api('/meetings/missing/speakers', 'POST', { speaker: 'S1', name: 'x' }))._status, 404);

  // action items -> tasks
  const tasks = await api(`/meetings/${m.id}/tasks`, 'POST', { items: [{ task: 'Update the ticket', owner: 'Yael Test', due: '2026-12-17' }, { task: 'Back up the databases' }], project: 'Upgrade' });
  assert.equal(tasks.length, 2);
  assert.deepEqual([tasks[0].owner, tasks[0].due, tasks[0].meeting_id, tasks[0].project, tasks[1].due], ['Yael Test', '2026-12-17', m.id, 'Upgrade', null]);
  assert.equal((await api('/tasks')).find((t) => t.id === tasks[0].id).meeting_title, m.title);
  const fromSummary = await api(`/meetings/${m.id}/tasks`, 'POST', {});
  assert.ok(Array.isArray(fromSummary));
  if (claudeOk) assert.equal(fromSummary.length, m.summary.action_items.length);
  assert.equal((await api('/meetings/missing/tasks', 'POST', {}))._status, 404);
  for (const t of [...tasks, ...fromSummary]) await api(`/tasks/${t.id}`, 'DELETE');

  // per-meeting language override, then reprocess
  assert.equal((await api(`/meetings/${m.id}`, 'PATCH', { language: 'en', status: 'hacked' })).language, 'en');
  assert.notEqual((await api(`/meetings/${m.id}`)).status, 'hacked');
  await api(`/meetings/${m.id}/reprocess`, 'POST');
  const re = await settled(m.id);
  assertProcessed(re);
  assert.ok(re.transcript.every((l) => l.lang === 'en'), re.transcript.map((l) => l.lang).join());
  assert.equal(re.speakers[spkId]?.name, 'Yael Test', 'manual names survive reprocessing');

  const renamed = await api(`/meetings/${m.id}`, 'PATCH', { title: 'Renamed fixture' });
  assert.equal(renamed.title, 'Renamed fixture');
  assert.equal((await api(`/pages/${m.page_id}`)).title, 'Renamed fixture');
});

test('meetings: merge two uploads, then delete', { timeout: 300000 }, async () => {
  const a = await upload('Part A.wav');
  await sleep(1100);
  const b = await upload('Part B.wav');
  // merge while both are still processing (the recorder does this after a restart): the stale runs must not win
  assert.equal((await api('/meetings/merge', 'POST', { ids: [] }))._status, 400);

  const merged = await api('/meetings/merge', 'POST', { ids: [b.id, a.id] });
  assert.equal(merged.id, a.id, 'merges into the earliest');
  assert.equal((await api(`/meetings/${b.id}`))._status, 404);
  const done = await settled(a.id);
  assertProcessed(done);
  await sleep(3000);
  assert.ok(Math.max(...(await api(`/meetings/${a.id}`)).transcript.map((l) => l.end)) > 60, 'not overwritten by a stale run');
  assert.ok(Math.max(...done.transcript.map((l) => l.end)) > 60, 'both parts transcribed');
  assert.equal((await api('/meetings')).filter((x) => [a.id, b.id].includes(x.id)).length, 1);

  for (const m of [done, meetingA].filter(Boolean)) {
    assert.ok((await api(`/meetings/${m.id}`, 'DELETE')).ok);
    assert.equal((await api(`/meetings/${m.id}`))._status, 404);
    assert.equal((await api(`/pages/${m.page_id}`))._status, 404);
    assert.ok(!fs.existsSync(m.audio_dir), 'audio removed');
    assert.ok(!(await api('/search?q=staging')).some((h) => h.ref === m.id));
  }
  const db = new DatabaseSync(path.join(SRV, 't.db'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM settings WHERE key IN (?, ?, ?)").get(`emb:${a.id}`, `emb:${b.id}`, `emb:${meetingA?.id}`).n, 0, 'voice embeddings of deleted meetings removed');
  db.close();
  assert.ok((await api('/meetings/missing', 'DELETE')).ok, 'deleting a missing meeting is a no-op');
});

test('MCP server: tools over stdio', { timeout: 60000 }, async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, '../bin/openminutes-mcp.js')], env: { ...process.env, OM_PORT: String(PORT) } }));
  try {
    const call = async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args });
      const text = r.content[0].text;
      if (r.isError) return { error: text };
      try { return JSON.parse(text); } catch { return text; }
    };
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ['list_tasks', 'create_task', 'update_task', 'search', 'create_page', 'get_meeting', 'list_events', 'recording']) assert.ok(names.includes(n), n);

    const t = await call('create_task', { title: 'MCP quokka task', owner: 'Dana', project: 'Ops', due: '2026-12-18', priority: 'urgent' });
    assert.equal(t.priority, 'urgent');
    assert.ok((await call('list_tasks', { owner: 'dana', open_only: true })).some((x) => x.id === t.id));
    assert.ok(!(await call('list_tasks', { project: 'other' })).some((x) => x.id === t.id));
    assert.ok((await call('list_tasks', { due_before: '2026-12-31' })).some((x) => x.id === t.id));
    assert.equal((await call('update_task', { id: t.id, status: 'done' })).status, 'done');
    assert.ok((await call('search', { query: 'quokka' })).some((h) => h.ref === t.id));

    const pg = await call('create_page', { title: 'MCP page', markdown: '# Heading\n- [x] numbat checked\n- bullet\n1. first\nplain text' });
    const page = await call('get_page', { id: pg.id });
    assert.deepEqual(page.content.map((b) => b.type), ['heading', 'checkListItem', 'bulletListItem', 'numberedListItem', 'paragraph']);
    assert.ok((await call('search', { query: 'numbat' })).some((h) => h.ref === pg.id));
    await call('append_to_page', { id: pg.id, markdown: 'appended line' });
    assert.equal((await call('get_page', { id: pg.id })).content.length, 6);

    const up = await upload('MCP meeting.wav');
    const gm = await call('get_meeting', { id: up.id, include_transcript: false });
    assert.equal(gm.title, 'MCP meeting');
    assert.equal(gm.transcript, undefined);
    assert.match((await call('get_meeting', { id: 'missing' })).error, /not found/);
    assert.ok(Array.isArray(await call('list_events', { days: 3 })));
    assert.equal((await call('recording', { action: 'status' })).recording, null);
    await call('delete_task', { id: t.id });
    await settled(up.id);  // let the worker finish before the server is stopped
    await api(`/meetings/${up.id}`, 'DELETE');
  } finally {
    await client.close();
  }
});
