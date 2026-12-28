import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { db, now, uid, parseMeeting, meetingText, getSettings, index, unindex, meetingLanguages, speakerName } from './db.js';
import { cosine, to16k } from './pipeline.js';
import { wavBuffer } from './whisper.js';
import { RECORDINGS_DIR } from './config.js';
import { summarize } from './ai.js';
import { bus } from './bus.js';
import { job } from './jobs.js';
import { ensureModels } from './setup.js';

export const getMeeting = (id) => parseMeeting(db.prepare('SELECT * FROM meetings WHERE id = ?').get(id));

export function updateMeeting(id, patch) {
  const cols = Object.keys(patch);
  const vals = cols.map((c) => (typeof patch[c] === 'object' && patch[c] !== null ? JSON.stringify(patch[c]) : patch[c]));
  db.prepare(`UPDATE meetings SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  const m = getMeeting(id);
  bus.emit('meeting', m);
  return m;
}

export function createMeeting({ title, source, app, event, audioDir }) {
  const id = uid();
  const pageId = uid();
  const t = now();
  db.prepare('INSERT INTO pages(id, title, icon, kind, content, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(pageId, title, '🎙️', 'meeting', '[]', t, t);
  db.prepare(`INSERT INTO meetings(id, title, page_id, status, started_at, source, app, event_id, attendees, audio_dir)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, title, pageId, 'recording', t, source, app || '', event?.id || null,
    JSON.stringify(event?.attendees || []), audioDir);
  const m = getMeeting(id);
  bus.emit('meeting', m);
  return m;
}

// Name remote speakers: known voice profiles first, then a 1:1 call's only other attendee.
function nameSpeakers(m, embeddings) {
  const speakers = getSettings().myName ? { me: { name: getSettings().myName, email: '' } } : {};
  const voices = db.prepare('SELECT * FROM voices').all().map((v) => ({ ...v, embedding: JSON.parse(v.embedding) }));
  const used = new Set();
  for (const [spk, emb] of Object.entries(embeddings)) {
    let best = null, score = 0.62;
    for (const v of voices) {
      const s = cosine(emb, v.embedding);
      if (s > score && !used.has(v.id)) { best = v; score = s; }
    }
    if (best) { used.add(best.id); speakers[spk] = { name: best.name, email: best.email, voiceId: best.id, auto: true }; }
  }
  const people = m.attendees.filter((a) => !a.room);
  const remote = Object.keys(embeddings).filter((s) => !speakers[s]);
  const others = people.filter((p) => !Object.values(speakers).some((s) => s.email && s.email === p.email)).filter((p) => !p.name.toLowerCase().includes(getSettings().myName.toLowerCase()));
  if (remote.length === 1 && others.length === 1) speakers[remote[0]] = { name: others[0].name || others[0].email, email: others[0].email, auto: true };
  return speakers;
}

function processInChild(dir, settings, onProgress) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./process-worker.js', import.meta.url)));
    child.on('message', (m) => { if (m.progress) onProgress(...m.progress); else if (m.error) reject(new Error(m.error)); else if (m.result) resolve(m.result); });
    child.on('exit', (code) => reject(new Error(`processing stopped (exit ${code})`)));  // no-op once settled
    child.send({ dir, settings });
  });
}

export function runProcessing(id) {
  return job(`proc:${id}`, `Transcribing ${getMeeting(id)?.title || 'meeting'}`, (set) => processMeeting(id, set));
}

async function processMeeting(id, set) {
  let m = getMeeting(id);
  const settings = getSettings();
  const progress = (p, label) => { updateMeeting(id, { progress: { p, label } }); set(`${Math.round(p * 100)}%`); };
  try {
    updateMeeting(id, { status: 'processing', error: null });
    updateMeeting(id, { progress: { p: 0.01, label: 'Downloading speech models' } });
    await ensureModels();
    const voice = db.prepare("SELECT value FROM settings WHERE key = 'voice:me'").get();
    const { transcript, embeddings, duration, myVoice } = await processInChild(m.audio_dir, { ...settings, languages: meetingLanguages(m, settings), myVoice: voice && JSON.parse(voice.value) }, progress);
    if (getMeeting(id)?.audio_dir !== m.audio_dir) return;  // merged into another recording or deleted meanwhile: a newer run owns it
    const speakers = { ...nameSpeakers(m, embeddings), ...m.speakers };
    db.prepare('UPDATE meetings SET transcript = ?, speakers = ? WHERE id = ?').run(JSON.stringify(transcript), JSON.stringify(speakers), id);
    // remember embeddings so a later rename can create a voice profile
    db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(`emb:${id}`, JSON.stringify(embeddings));
    if (myVoice) db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('voice:me', JSON.stringify(myVoice));
    indexMeeting(getMeeting(id));
    m = updateMeeting(id, { progress: { p: 0.95, label: 'Writing summary' }, ended_at: m.ended_at || new Date(Date.parse(m.started_at) + duration * 1000).toISOString() });
    // the transcript is saved by now: a failed summary (AI down, spend limit) must not fail the meeting
    const err = await summarizeMeeting(id).then(() => null, (e) => `Summary failed: ${e.message || e}`);
    updateMeeting(id, { status: 'ready', progress: null, error: err });
  } catch (e) {
    updateMeeting(id, { status: 'failed', error: String(e.message || e), progress: null });
  }
}

export async function summarizeMeeting(id) {
  const m = getMeeting(id);
  const text = meetingText(m, true);
  if (!text.trim()) {
    updateMeeting(id, { summary: { title: m.title, summary: 'No speech was detected.', decisions: [], action_items: [], topics: [], open_questions: [] } });
    return;
  }
  const ctx = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(`ctx:${id}`)?.value || 'null');
  const callContext = ctx && [...ctx.titles.map((t) => `window: ${t}`), ...ctx.text].join('\n').slice(0, 6000);
  const s = await summarize({ ...m, callContext }, text, getSettings());
  const patch = { summary: s };
  // a calendar match can be wrong (call recorded during an unrelated event): then title from the content
  const wrongEvent = m.event_id && s.matches_event === false;
  if (wrongEvent) Object.assign(patch, { event_id: null, attendees: [] });
  const keepTitle = !wrongEvent && (m.event_id || !/^(Meeting|Recording|\w+ call )/.test(m.title));
  if (!keepTitle && s.title) patch.title = s.title;
  // names the AI read from the conversation fill speakers that voice profiles and the calendar left unnamed
  const guessed = Object.entries(s.speaker_names || {}).filter(([k, v]) => /^Speaker \d+$/.test(k) && v && !/^Speaker/i.test(v));
  if (guessed.length) {
    const speakers = { ...m.speakers };
    for (const [k, name] of guessed) { const spk = `S${k.split(' ')[1]}`; if (!speakers[spk]?.name) speakers[spk] = { name, email: '', auto: true, guessed: true }; }
    patch.speakers = speakers;
  }
  const u = updateMeeting(id, patch);
  db.prepare('UPDATE pages SET title = ? WHERE id = ?').run(u.title, u.page_id);
  indexMeeting(u);
}

// search covers the transcript even when no summary could be written
export function indexMeeting(m) {
  const s = m.summary || {};
  index('meeting', m.id, m.title, `${s.summary || ''}\n${(s.action_items || []).map((a) => a.task).join('\n')}\n${meetingText(m, true)}`);
}

export function renameSpeaker(id, speaker, { name, email = '' }) {
  const m = getMeeting(id);
  const speakers = { ...m.speakers, [speaker]: { name, email } };
  const embs = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(`emb:${id}`)?.value || '{}');
  if (embs[speaker] && name) {
    const v = db.prepare('SELECT * FROM voices WHERE lower(name) = lower(?)').get(name);
    if (v) {
      // running average keeps the profile stable as it learns
      const old = JSON.parse(v.embedding), n = v.samples;
      const avg = old.map((x, i) => (x * n + embs[speaker][i]) / (n + 1));
      db.prepare('UPDATE voices SET embedding = ?, samples = ?, email = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(avg), n + 1, email || v.email, now(), v.id);
    } else {
      db.prepare('INSERT INTO voices(id, name, email, embedding, updated_at) VALUES(?,?,?,?,?)').run(uid(), name, email, JSON.stringify(embs[speaker]), now());
    }
  }
  // action items owned by this speaker follow the new name
  const old = speakerName(m, speaker);
  const summary = m.summary && { ...m.summary, action_items: (m.summary.action_items || []).map((a) => (a.owner === old || a.owner === `Speaker ${speaker.replace('S', '')}` ? { ...a, owner: name } : a)) };
  return updateMeeting(id, summary ? { speakers, summary } : { speakers });
}

// Join recordings of one meeting (split by a restart) into the earliest one, keeping the real time gaps.
// contiguous: parts follow each other with a 1s gap instead of real wall-clock gaps (continuing a meeting days later)
export function mergeMeetings(ids, { contiguous = false } = {}) {
  const parts = ids.map(getMeeting).filter((m) => m?.audio_dir).sort((a, b) => a.started_at.localeCompare(b.started_at));
  if (parts.length < 2) return parts[0];
  const [base] = parts, t0 = Date.parse(base.started_at);
  const dir = path.join(RECORDINGS_DIR, `${base.started_at.replace(/[:.]/g, '-')}-merged`);
  fs.mkdirSync(dir, { recursive: true });
  for (const ch of ['mic', 'system']) {
    const chunks = [];
    let len = 0;
    for (const p of parts) {
      const s = to16k(path.join(p.audio_dir, `${ch}.wav`), path.join(dir, `${ch}.part.wav`));
      if (!s) continue;
      const at = contiguous ? len + (len ? 16000 : 0) : Math.round(((Date.parse(p.started_at) - t0) / 1000) * 16000);
      if (at > len) { chunks.push(new Float32Array(at - len)); len = at; }
      chunks.push(s); len += s.length;
    }
    fs.rmSync(path.join(dir, `${ch}.part.wav`), { force: true });
    if (!len) continue;
    const all = new Float32Array(len);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    fs.writeFileSync(path.join(dir, `${ch}.wav`), wavBuffer(all));
  }
  // source audio stays on disk; only the extra meeting rows (and their untouched note pages) go
  for (const p of parts.slice(1)) {
    db.prepare("DELETE FROM pages WHERE id = ? AND (content IS NULL OR content IN ('', '[]'))").run(p.page_id);
    db.prepare('DELETE FROM meetings WHERE id = ?').run(p.id);
    db.prepare('DELETE FROM settings WHERE key = ?').run(`emb:${p.id}`);
    unindex('meeting', p.id);
  }
  const ended = parts.map((p) => p.ended_at).filter(Boolean).sort().pop();
  updateMeeting(base.id, { audio_dir: dir, ended_at: ended, status: 'processing' });
  runProcessing(base.id);
  return getMeeting(base.id);
}

// Earlier parts of the same calendar meeting that ended shortly before this one started.
export function recentParts(m) {
  if (!m?.event_id) return [];
  const rows = db.prepare('SELECT id, started_at, ended_at FROM meetings WHERE event_id = ? AND id != ? AND started_at < ? ORDER BY started_at DESC')
    .all(m.event_id, m.id, m.started_at);
  const out = [];
  let from = Date.parse(m.started_at);
  for (const r of rows) {  // walk back through the chain of parts, each within 15 min of the next
    if (!r.ended_at || Date.parse(r.ended_at) < from - 15 * 60_000) break;
    out.push(r.id); from = Date.parse(r.started_at);
  }
  return out;
}
