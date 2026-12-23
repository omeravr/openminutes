// Live transcript while recording: tail the growing WAV files, cut at pauses, transcribe with the fast models.
// Preview only: the full pipeline (diarization, large Hebrew model) replaces it when the call ends.
import fs from 'node:fs';
import path from 'node:path';
import { transcribe } from './whisper.js';
import { chooseLanguage, isHallucination, similarity, collapseRepeats } from './pipeline.js';
import { getSettings, meetingLanguages, db } from './db.js';
import { bus } from './bus.js';

const sessions = new Map(); // meetingId -> { lines, timer, chans, queue }

export const liveLines = (id) => sessions.get(id)?.lines || [];

export function readHeader(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  let o = 12, fmt = null;
  while (o + 8 <= buf.length) {
    const id = buf.toString('ascii', o, o + 4), size = buf.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { ch: buf.readUInt16LE(o + 10), rate: buf.readUInt32LE(o + 12), bits: buf.readUInt16LE(o + 22) };
    if (id === 'data') return fmt && { ...fmt, data: o + 8 };  // size field is not final while recording: read to EOF
    o += 8 + size + (size & 1);
  }
  return null;
}

// interleaved PCM (float32 or int16) -> mono float32
export function toMono(bytes, { ch, bits }) {
  const n = Math.floor(bytes.length / (ch * bits / 8));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) {
      const off = (i * ch + c) * bits / 8;
      s += bits === 32 ? bytes.readFloatLE(off) : bytes.readInt16LE(off) / 32768;
    }
    out[i] = s / ch;
  }
  return out;
}

export function resample(x, from, to = 16000) {
  if (from === to) return x;
  const out = new Float32Array(Math.floor(x.length * to / from));
  const r = from / to;
  for (let i = 0; i < out.length; i++) {
    const p = i * r, a = Math.floor(p), f = p - a;
    out[i] = x[a] * (1 - f) + (x[Math.min(a + 1, x.length - 1)] ?? 0) * f;
  }
  return out;
}

const rms = (x, a = 0, b = x.length) => { let t = 0; for (let i = a; i < b; i++) t += x[i] * x[i]; return Math.sqrt(t / Math.max(1, b - a)); };

// Where to cut the buffer: last pause after 3s, or the quietest spot once it is 15s long. -1 = keep waiting.
export function cutPoint(x, rate) {
  const win = Math.floor(rate / 10), dur = x.length / rate;
  if (dur < 4) return -1;
  let lastQuiet = -1, min = Infinity, minAt = -1;
  const stop = Math.min(x.length - Math.floor(rate * 0.3), 15 * rate);  // never more than 15s per chunk
  for (let a = Math.floor(3 * rate); a + win <= stop; a += win) {
    const e = rms(x, a, a + win);
    if (e < 0.006) lastQuiet = a + win;
    if (a > 8 * rate && e < min) { min = e; minAt = a + win; }
  }
  if (lastQuiet > 0) return lastQuiet;
  return dur >= 15 ? minAt : -1;
}

export function startLive(meetingId, dir) {
  const s = { lines: [], queue: Promise.resolve(), chans: ['mic', 'system'].map((name) => ({ name, file: path.join(dir, `${name}.wav`), hdr: null, pos: 0, buf: new Float32Array(0), t0: 0, langs: {} })) };
  s.timer = setInterval(() => { for (const c of s.chans) try { tick(meetingId, s, c); } catch {} }, 3000);
  sessions.set(meetingId, s);
}

export function stopLive(meetingId) {
  const s = sessions.get(meetingId);
  if (s) clearInterval(s.timer);
  setTimeout(() => sessions.delete(meetingId), 10 * 60_000).unref();  // keep for the page until the final transcript lands
}

function tick(id, s, c) {
  if (!fs.existsSync(c.file)) return;
  const fd = fs.openSync(c.file, 'r');
  try {
    if (!c.hdr) {
      const b = Buffer.alloc(4096);
      c.hdr = readHeader(b.subarray(0, fs.readSync(fd, b, 0, 4096, 0)));
      if (!c.hdr) return;
    }
    const frame = c.hdr.ch * c.hdr.bits / 8;
    const size = fs.fstatSync(fd).size - c.hdr.data - c.pos;
    const bytes = Math.floor(size / frame) * frame;
    if (bytes <= 0) return;
    const b = Buffer.alloc(bytes);
    fs.readSync(fd, b, 0, bytes, c.hdr.data + c.pos);
    c.pos += bytes;
    const merged = new Float32Array(c.buf.length + bytes / frame);
    merged.set(c.buf); merged.set(toMono(b, c.hdr), c.buf.length);
    c.buf = merged;
  } finally { fs.closeSync(fd); }
  const cut = cutPoint(c.buf, c.hdr.rate);
  if (cut < 0) return;
  const chunk = c.buf.slice(0, cut), start = c.t0;
  c.buf = c.buf.slice(cut);
  c.t0 += cut / c.hdr.rate;
  if (rms(chunk) < 0.008) return;  // silence or a muted mic
  s.queue = s.queue.then(() => transcribeChunk(id, s, c, resample(chunk, c.hdr.rate), start)).catch(() => {});
}

async function transcribeChunk(id, s, c, clip, start) {
  const settings = getSettings();
  const allowed = meetingLanguages(db.prepare('SELECT language FROM meetings WHERE id = ?').get(id), settings);  // re-read: can change mid-call
  const first = await transcribe('turbo', clip, allowed.length === 1 ? allowed[0] : 'auto');
  // until this channel has a history, assume the first configured language (Hebrew by default)
  const prior = Object.entries(c.langs).sort((a, b) => b[1] - a[1])[0]?.[0] || allowed[0];
  const lang = allowed.length === 1 ? allowed[0] : chooseLanguage(first, allowed, prior);
  for (const l of allowed) c.langs[l] = (c.langs[l] || 0) + (first.language_probabilities?.[l] || 0) * clip.length;
  let res = first;
  if (lang === 'he' && settings.hebrewModel) res = await transcribe('hebrew', clip, 'he', settings.vocabulary || '');
  else if (!(first.detected_language || first.language || '').startsWith(lang)) res = await transcribe('turbo', clip, lang, settings.vocabulary || '');
  const text = collapseRepeats(res.text || '').replace(/[\u202A-\u202E\u200E\u200F]/g, '').replace(/\s+/g, ' ').trim().replace(/^[,."'\s]+/, '');
  if (!text || isHallucination(text, res)) return;
  const end = start + clip.length / 16000;
  // the mic hears the call through the speakers: skip what the call channel already said
  if (c.name === 'mic' && s.lines.some((l) => l.channel === 'system' && l.end > start - 5 && similarity(l.text, text) > 0.55)) return;
  const line = { channel: c.name, start: +start.toFixed(1), end: +end.toFixed(1), lang, text };
  s.lines.push(line);
  bus.emit('live', { id, line });
}
