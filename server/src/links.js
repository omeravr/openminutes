// Second-brain layer: [[links]] between pages, meetings, people and tasks, backlinks, people pages,
// daily journal pages, the graph and a one-way Markdown (Obsidian vault) export.
import fs from 'node:fs';
import path from 'node:path';
import { db, now, uid, getSettings, blocksToText, index } from './db.js';
import { bus } from './bus.js';

// ---- link parsing
const HREF = /^#\/(page|meeting|person|tasks|wiki)\/([^?]+)/;
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// BlockNote blocks -> [{ kind, id }]: in-app links (#/page/<id>, #/person/<name>, #/wiki/<Name>) and typed [[Name]] / [[Name|alias]]
export function parseLinks(blocks) {
  const out = [];
  const inline = (xs) => {
    for (const x of Array.isArray(xs) ? xs : []) {
      const m = x.type === 'link' && HREF.exec(x.href || '');
      if (m) out.push({ kind: m[1] === 'tasks' ? 'task' : m[1], id: dec(m[2]) });
      if (x.type === 'link') inline(x.content);
      else if (typeof x.text === 'string') for (const w of x.text.matchAll(/\[\[([^[\]|]+)(?:\|[^\]]*)?\]\]/g)) if (w[1].trim()) out.push({ kind: 'wiki', id: w[1].trim() });
    }
  };
  const walk = (bs) => {
    for (const b of bs || []) {
      inline(b.content);
      for (const r of b.content?.rows || []) for (const c of r.cells || []) inline(Array.isArray(c) ? c : c.content);
      walk(b.children);
    }
  };
  walk(blocks);
  const seen = new Set();
  return out.filter((l) => { const k = `${l.kind}:${l.id.toLowerCase()}`; return !seen.has(k) && seen.add(k); });
}

// ---- people, derived from meeting attendees, named speakers and task owners
const GENERIC = /^(me|speaker \d+|unknown|s\d+)$/i;
export function people() {
  const byKey = new Map(), byEmail = new Map();
  const add = (name, email = '') => {
    name = (name || '').trim(); email = (email || '').trim().toLowerCase();
    if (!name || GENERIC.test(name)) return null;
    let p = (email && byEmail.get(email)) || byKey.get(name.toLowerCase());
    if (!p) { p = { name, email, meetings: new Set(), owners: new Set() }; byKey.set(name.toLowerCase(), p); }
    if (email && !p.email) p.email = email;
    if (email) byEmail.set(email, p);
    // a real name beats an email address used as a name
    if (p.name.includes('@') && !name.includes('@')) { byKey.delete(p.name.toLowerCase()); p.name = name; byKey.set(name.toLowerCase(), p); }
    return p;
  };
  for (const m of db.prepare('SELECT id, attendees, speakers FROM meetings').all()) {
    for (const a of JSON.parse(m.attendees || '[]')) if (!a.room) add(a.name || a.email, a.email)?.meetings.add(m.id);
    for (const s of Object.values(JSON.parse(m.speakers || '{}'))) add(s?.name, s?.email)?.meetings.add(m.id);
  }
  // a one-word owner ("dana") belongs to the only person with that first name, if there is exactly one
  const first = new Map();
  for (const p of byKey.values()) { const f = p.name.split(/\s+/)[0].toLowerCase(); first.set(f, first.has(f) ? null : p); }
  for (const { owner } of db.prepare("SELECT DISTINCT owner FROM tasks WHERE owner != ''").all()) {
    const o = owner.trim(), l = o.toLowerCase();
    const p = byKey.get(l) || byEmail.get(l) || (!/\s/.test(l) && first.get(l)) || add(o);
    p?.owners.add(l);
  }
  for (const p of byKey.values()) p.owners.add(p.name.toLowerCase());
  return [...new Set(byKey.values())];
}
export const listPeople = () => {
  const open = db.prepare("SELECT lower(trim(owner)) AS o, COUNT(*) AS n FROM tasks WHERE status != 'done' AND owner != '' GROUP BY 1").all();
  return people().map((p) => ({ name: p.name, email: p.email, meetings: p.meetings.size, open_tasks: open.filter((r) => p.owners.has(r.o)).reduce((a, r) => a + r.n, 0) }))
    .sort((a, b) => b.meetings - a.meetings || a.name.localeCompare(b.name));
};
const findPerson = (name) => people().find((p) => p.name.toLowerCase() === name.trim().toLowerCase() || (p.email && p.email === name.trim().toLowerCase()));

export function getPerson(name) {
  const p = findPerson(name);
  if (!p) return null;
  const meetings = db.prepare(`SELECT id, title, started_at, ended_at, status, summary FROM meetings ORDER BY started_at DESC`).all().filter((m) => p.meetings.has(m.id) || m.summary);
  const tasks = db.prepare('SELECT id, title, status, priority, due, owner, meeting_id FROM tasks').all();
  const isOwner = (o) => p.owners.has((o || '').trim().toLowerCase());
  // AI action items owned by them that were not turned into tasks yet
  const actionItems = meetings.flatMap((m) => (m.summary ? JSON.parse(m.summary).action_items || [] : [])
    .filter((a) => isOwner(a.owner) && !tasks.some((t) => t.meeting_id === m.id && t.title === a.task))
    .map((a) => ({ task: a.task, due: a.due || null, meeting_id: m.id, meeting_title: m.title, started_at: m.started_at })));
  return {
    name: p.name, email: p.email,
    meetings: meetings.filter((m) => p.meetings.has(m.id)).map(({ summary, ...m }) => m),
    tasks: tasks.filter((t) => t.status !== 'done' && isOwner(t.owner)),
    action_items: actionItems.slice(0, 50),
    ...backlinks('person', p.name),
  };
}

// ---- titles and name resolution
export function titleOf(kind, id) {
  if (kind === 'page') return db.prepare('SELECT title FROM pages WHERE id = ? AND archived = 0').get(id)?.title ?? null;
  if (kind === 'meeting') return db.prepare('SELECT title FROM meetings WHERE id = ?').get(id)?.title ?? null;
  if (kind === 'task') return db.prepare('SELECT title FROM tasks WHERE id = ?').get(id)?.title ?? null;
  if (kind === 'person') return findPerson(id)?.name ?? null;
  return null;
}

export function resolveName(name, ppl) {
  const n = name.trim();
  const pg = db.prepare("SELECT id FROM pages WHERE archived = 0 AND kind IN ('page', 'journal') AND lower(title) = lower(?) ORDER BY created_at").get(n);
  if (pg) return { kind: 'page', id: pg.id };
  const m = db.prepare('SELECT id FROM meetings WHERE lower(title) = lower(?) ORDER BY started_at DESC').get(n);
  if (m) return { kind: 'meeting', id: m.id };
  const p = (ppl || people()).find((x) => x.name.toLowerCase() === n.toLowerCase());
  return p ? { kind: 'person', id: p.name } : null;
}

// [[Name]] click: open what the name points at, or create a page with that title
export function resolveOrCreate(name) {
  if (!name?.trim()) return [400, { error: 'name required' }];
  const hit = resolveName(name);
  if (hit) return hit;
  const id = uid(), t = now();
  db.prepare("INSERT INTO pages(id, title, icon, content, kind, created_at, updated_at) VALUES(?,?,?,?,'page',?,?)").run(id, name.trim(), '', '[]', t, t);
  index('page', id, name.trim(), '');
  bus.emit('pages');
  return { kind: 'page', id, created: true };
}

// ---- links table
export function saveLinks(fromKind, fromId, blocks) {
  db.prepare('DELETE FROM links WHERE from_kind = ? AND from_id = ?').run(fromKind, fromId);
  const found = parseLinks(blocks);
  if (!found.length) return;
  const ppl = found.some((l) => l.kind === 'wiki') ? people() : null;
  const ins = db.prepare('INSERT INTO links(from_kind, from_id, to_kind, to_id) VALUES(?,?,?,?)');
  for (const l of found) { const r = (l.kind === 'wiki' && resolveName(l.id, ppl)) || l; ins.run(fromKind, fromId, r.kind, r.id); }
}

// links stored for a page body: meeting notes pages link from their meeting
export function saveLinksForPage(pg) {
  if (!pg) return;
  const m = pg.kind === 'meeting' && db.prepare('SELECT id FROM meetings WHERE page_id = ?').get(pg.id);
  saveLinks(m ? 'meeting' : 'page', m ? m.id : pg.id, JSON.parse(pg.content || '[]'));
}

const ftsPhrase = (s) => `"${s.replace(/"/g, '')}"`;
export function backlinks(kind, id) {
  const title = titleOf(kind, id);
  if (title == null) return null;
  const self = (k, i) => k === kind && (kind === 'person' ? i.toLowerCase() === id.toLowerCase() : i === id);
  const rows = db.prepare(`SELECT DISTINCT from_kind, from_id FROM links WHERE (to_kind = ? AND lower(to_id) = lower(?)) OR (to_kind = 'wiki' AND lower(to_id) = lower(?))`)
    .all(kind, kind === 'person' ? title : id, title);
  const linked = rows.filter((r) => !self(r.from_kind, r.from_id)).map((r) => ({ kind: r.from_kind, id: r.from_id, title: titleOf(r.from_kind, r.from_id) })).filter((r) => r.title != null);
  const seen = new Set(linked.map((l) => `${l.kind}:${l.id}`));
  // unlinked mentions: the title as a phrase anywhere in search, minus what already links here
  const mentions = title.trim().length < 3 ? [] : db.prepare(`SELECT kind, ref AS id, title, snippet(search, 3, char(2), char(3), '…', 12) AS snippet FROM search WHERE search MATCH ? ORDER BY rank LIMIT 30`)
    .all(ftsPhrase(title)).filter((h) => !self(h.kind, h.id) && !seen.has(`${h.kind}:${h.id}`)).slice(0, 20);
  return { title, linked, mentions };
}

// ---- [[ autocomplete
export function suggest(q = '') {
  const like = `%${q.trim().replace(/[%_]/g, '')}%`, ql = q.trim().toLowerCase();
  const pages = db.prepare("SELECT id, title, icon, kind FROM pages WHERE archived = 0 AND kind IN ('page', 'journal') AND title != '' AND title LIKE ? ORDER BY updated_at DESC LIMIT 6").all(like)
    .map((p) => ({ kind: 'page', id: p.id, title: p.title, sub: p.kind === 'journal' ? 'Journal' : 'Page' }));
  const ppl = people().filter((p) => p.name.toLowerCase().includes(ql)).sort((a, b) => b.meetings.size - a.meetings.size).slice(0, 5)
    .map((p) => ({ kind: 'person', id: p.name, title: p.name, sub: 'Person' }));
  const meetings = db.prepare('SELECT id, title, started_at FROM meetings WHERE title LIKE ? ORDER BY started_at DESC LIMIT 5').all(like)
    .map((m) => ({ kind: 'meeting', id: m.id, title: m.title, sub: `Meeting, ${m.started_at?.slice(0, 10) || ''}` }));
  const tasks = db.prepare("SELECT id, title FROM tasks WHERE status != 'done' AND title LIKE ? ORDER BY updated_at DESC LIMIT 4").all(like)
    .map((t) => ({ kind: 'task', id: t.id, title: t.title, sub: 'Task' }));
  return [...pages, ...ppl, ...meetings, ...tasks];
}

// ---- journal: one page per local day, id journal-YYYY-MM-DD
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const journalTitle = (date) => { const d = new Date(`${date}T12:00:00`); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
export const localDate = (t = new Date()) => { const d = new Date(t); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

export function journal(date = 'today') {
  if (date === 'today') date = localDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return [400, { error: 'date must be YYYY-MM-DD' }];
  const id = `journal-${date}`;
  let pg = db.prepare('SELECT * FROM pages WHERE id = ?').get(id);
  if (!pg) {
    const t = now(), title = journalTitle(date);
    db.prepare("INSERT INTO pages(id, title, icon, content, kind, created_at, updated_at) VALUES(?,?,?,?,'journal',?,?)").run(id, title, '📓', '[]', t, t);
    index('page', id, title, '');
    pg = db.prepare('SELECT * FROM pages WHERE id = ?').get(id);
  }
  const from = new Date(`${date}T00:00:00`), to = new Date(from); to.setDate(to.getDate() + 1);
  const meetings = db.prepare('SELECT id, title, started_at, ended_at, status FROM meetings WHERE started_at >= ? AND started_at < ? ORDER BY started_at')
    .all(from.toISOString(), to.toISOString());
  const tasks = db.prepare("SELECT id, title, status, priority, due, owner FROM tasks WHERE due = ? ORDER BY status = 'done', position").all(date);
  return { ...pg, content: JSON.parse(pg.content), date, meetings, tasks };
}

// typed [[Name]] in appended text becomes a real link, like one picked from the [[ menu
const linkify = (blocks) => blocks.map((b) => ({
  ...b,
  content: Array.isArray(b.content) ? b.content.flatMap((x) => (x.type !== 'text' || !x.text?.includes('[[') ? [x]
    : x.text.split(/(\[\[[^[\]|]+\]\])/).filter(Boolean).map((t) => {
      const m = /^\[\[(.+)\]\]$/.exec(t);
      return m && m[1].trim() ? { type: 'link', href: `#/wiki/${encodeURIComponent(m[1].trim())}`, content: [{ type: 'text', text: m[1].trim(), styles: {} }] } : { ...x, text: t };
    }))) : b.content,
  children: b.children && linkify(b.children),
}));

export function appendToJournal(blocks, date = 'today') {
  if (!Array.isArray(blocks) || !blocks.length) return [400, { error: 'nothing to append' }];
  blocks = linkify(blocks);
  const j = journal(date);
  if (Array.isArray(j)) return j;
  const content = [...j.content, ...blocks];
  db.prepare('UPDATE pages SET content = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(content), now(), j.id);
  index('page', j.id, j.title, blocksToText(content));
  saveLinks('page', j.id, content);
  bus.emit('pages');
  return { id: j.id, date: j.date, title: j.title, appended: blocks.length };
}

// ---- graph: pages, meetings, people; edges from links and meeting attendance
export function graph() {
  const nodes = new Map(), edges = new Map();
  const key = (kind, id) => `${kind}:${kind === 'person' ? id.toLowerCase() : id}`;
  const node = (kind, id, title) => nodes.set(key(kind, id), { id: key(kind, id), kind, ref: id, title: title || 'Untitled' });
  const edge = (a, b) => { if (a !== b && nodes.has(a) && nodes.has(b)) edges.set([a, b].sort().join('|'), { source: a, target: b }); };
  const byTitle = new Map();
  for (const p of db.prepare("SELECT id, title FROM pages WHERE archived = 0 AND kind IN ('page', 'journal')").all()) { node('page', p.id, p.title); byTitle.set(p.title.toLowerCase(), key('page', p.id)); }
  for (const m of db.prepare('SELECT id, title FROM meetings').all()) node('meeting', m.id, m.title);
  const ppl = people();
  for (const p of ppl) node('person', p.name, p.name);
  for (const p of ppl) for (const m of p.meetings) edge(key('person', p.name), key('meeting', m));
  for (const l of db.prepare('SELECT * FROM links').all()) edge(key(l.from_kind, l.from_id), l.to_kind === 'wiki' ? byTitle.get(l.to_id.toLowerCase()) : key(l.to_kind, l.to_id));
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

// ---- Markdown export (one way): an Obsidian-ready vault with [[wikilinks]] and YAML front matter
const yaml = (o) => `---\n${Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))
  .map(([k, v]) => `${k}: ${Array.isArray(v) ? `\n${v.map((x) => `  - ${JSON.stringify(x)}`).join('\n')}` : JSON.stringify(v)}`).join('\n')}\n---\n\n`;
const ts = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function blocksToMd(blocks, linkName = () => null) {
  const inline = (xs) => (Array.isArray(xs) ? xs : []).map((x) => {
    if (x.type === 'link') {
      const text = inline(x.content), m = HREF.exec(x.href || '');
      if (!m) return `[${text}](${x.href})`;
      const target = m[1] === 'wiki' ? dec(m[2]) : linkName(m[1] === 'tasks' ? 'task' : m[1], dec(m[2]));
      return target ? (target === text ? `[[${target}]]` : `[[${target}|${text}]]`) : text;
    }
    let t = x.text || '';
    const s = x.styles || {};
    if (!t.trim()) return t;
    if (s.code) t = `\`${t}\``;
    if (s.bold) t = `**${t}**`;
    if (s.italic) t = `*${t}*`;
    if (s.strike) t = `~~${t}~~`;
    return t;
  }).join('');
  const out = [];
  const walk = (bs, depth) => {
    let n = 0;
    for (const b of bs || []) {
      const pad = '  '.repeat(depth), c = inline(b.content);
      n = b.type === 'numberedListItem' ? n + 1 : 0;
      if (b.type === 'heading') out.push(`${'#'.repeat(b.props?.level || 1)} ${c}`);
      else if (b.type === 'bulletListItem' || b.type === 'toggleListItem') out.push(`${pad}- ${c}`);
      else if (b.type === 'numberedListItem') out.push(`${pad}${n}. ${c}`);
      else if (b.type === 'checkListItem') out.push(`${pad}- [${b.props?.checked ? 'x' : ' '}] ${c}`);
      else if (b.type === 'quote') out.push(`> ${c}`);
      else if (b.type === 'codeBlock') out.push(`\`\`\`${b.props?.language || ''}\n${(b.content || []).map((x) => x.text || '').join('')}\n\`\`\``);
      else if (b.content?.rows) {
        const rows = b.content.rows.map((r) => `| ${r.cells.map((cell) => inline(Array.isArray(cell) ? cell : cell.content).replace(/\|/g, '\\|')).join(' | ')} |`);
        out.push(rows[0], `|${' --- |'.repeat(b.content.rows[0].cells.length)}`, ...rows.slice(1));
      } else out.push(pad + c);
      walk(b.children, depth + 1);
      if (!depth && !/ListItem$/.test(b.type)) out.push('');  // blank line ends a paragraph, list items stay together
    }
  };
  walk(blocks, 0);
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function exportMarkdown(dir) {
  if (!dir || !fs.existsSync(dir)) return [400, { error: 'Folder not found' }];
  const root = path.join(dir, 'OpenMinutes');
  const FOLDERS = ['Pages', 'Journal', 'Meetings', 'People'];
  // one-way: replace the .md files this export wrote last time, leave anything else (e.g. .obsidian) alone
  for (const f of FOLDERS) {
    fs.mkdirSync(path.join(root, f), { recursive: true });
    for (const x of fs.readdirSync(path.join(root, f))) if (x.endsWith('.md')) fs.rmSync(path.join(root, f, x));
  }
  const used = new Set(), names = new Map();
  // vault-wide unique basenames so [[Name]] always resolves to one file
  const nameFor = (kind, id, title) => {
    const base = (title || 'Untitled').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Untitled';
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} (${i})`;
    used.add(n.toLowerCase());
    names.set(`${kind}:${kind === 'person' ? id.toLowerCase() : id}`, n);
    return n;
  };
  const linkName = (kind, id) => names.get(`${kind}:${kind === 'person' ? id.toLowerCase() : id}`) || (kind === 'person' ? id : null);
  const pages = db.prepare("SELECT * FROM pages WHERE archived = 0 AND kind IN ('page', 'journal') ORDER BY created_at").all();
  const meetings = db.prepare('SELECT * FROM meetings ORDER BY started_at').all();
  const ppl = people();
  for (const p of ppl) nameFor('person', p.name, p.name);
  for (const p of pages) nameFor('page', p.id, p.title);
  for (const m of meetings) nameFor('meeting', m.id, `${m.started_at?.slice(0, 10) || ''} ${m.title}`);
  const tasks = db.prepare('SELECT * FROM tasks').all();
  const write = (folder, kind, id, text) => fs.writeFileSync(path.join(root, folder, `${linkName(kind, id)}.md`), text);
  const personLink = (n) => { const p = ppl.find((x) => x.owners.has((n || '').trim().toLowerCase())); return p ? `[[${linkName('person', p.name)}]]` : n; };
  let files = 0;
  for (const p of pages) {
    const isJ = p.kind === 'journal', date = isJ ? p.id.slice(8) : null;
    let body = blocksToMd(JSON.parse(p.content || '[]'), linkName);
    if (isJ) {
      const day = meetings.filter((m) => m.started_at && localDate(m.started_at) === date);
      if (day.length) body = `## Meetings\n${day.map((m) => `- [[${linkName('meeting', m.id)}]]`).join('\n')}\n\n${body}`;
    }
    write(isJ ? 'Journal' : 'Pages', 'page', p.id, yaml({ title: p.title, type: isJ ? 'journal' : 'page', date, id: p.id, created: p.created_at, updated: p.updated_at }) + body + '\n');
    files++;
  }
  for (const m of meetings) {
    const s = m.summary ? JSON.parse(m.summary) : {}, speakers = JSON.parse(m.speakers || '{}');
    const attendees = ppl.filter((p) => p.meetings.has(m.id)).map((p) => `[[${linkName('person', p.name)}]]`);
    const notes = m.page_id && db.prepare('SELECT content FROM pages WHERE id = ?').get(m.page_id);
    const who = (spk) => speakers[spk]?.name || (spk === 'me' ? getSettings().myName || 'Me' : `Speaker ${String(spk).replace('S', '')}`);
    const parts = [];
    if (s.summary) parts.push(`## Summary\n${s.summary}`);
    if (s.action_items?.length) parts.push(`## Action items\n${s.action_items.map((a) => {
      const t = tasks.find((x) => x.meeting_id === m.id && x.title === a.task);
      return `- [${t?.status === 'done' ? 'x' : ' '}] ${a.task}${a.owner ? ` (${personLink(a.owner)})` : ''}${a.due ? ` due ${a.due}` : ''}`;
    }).join('\n')}`);
    if (s.decisions?.length) parts.push(`## Decisions\n${s.decisions.map((d) => `- ${d}`).join('\n')}`);
    for (const t of s.topics || []) parts.push(`## ${t.title}\n${(t.points || []).map((p) => `- ${p.text ?? p}`).join('\n')}`);
    if (s.open_questions?.length) parts.push(`## Open questions\n${s.open_questions.map((d) => `- ${d}`).join('\n')}`);
    const nb = notes && blocksToMd(JSON.parse(notes.content || '[]'), linkName);
    if (nb?.trim()) parts.push(`## My notes\n${nb}`);
    const tx = JSON.parse(m.transcript || '[]');
    if (tx.length) parts.push(`## Transcript\n${tx.map((l) => `[${ts(l.start)}] **${who(l.speaker)}:** ${l.text}`).join('\n\n')}`);
    write('Meetings', 'meeting', m.id, yaml({ title: m.title, type: 'meeting', date: m.started_at, ended: m.ended_at, app: m.app, id: m.id, attendees }) + `# ${m.title}\n\n${parts.join('\n\n')}\n`);
    files++;
  }
  for (const p of ppl) {
    const ms = meetings.filter((m) => p.meetings.has(m.id)).reverse();
    const open = tasks.filter((t) => t.status !== 'done' && p.owners.has((t.owner || '').trim().toLowerCase()));
    const body = [`# ${p.name}`, ms.length && `## Meetings\n${ms.map((m) => `- [[${linkName('meeting', m.id)}]]`).join('\n')}`,
      open.length && `## Open tasks\n${open.map((t) => `- [ ] ${t.title}${t.due ? ` due ${t.due}` : ''}`).join('\n')}`].filter(Boolean).join('\n\n');
    write('People', 'person', p.name, yaml({ title: p.name, type: 'person', email: p.email }) + body + '\n');
    files++;
  }
  return { dir: root, files };
}
