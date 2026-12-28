// Meeting audio -> speaker-labelled, language-aware transcript.
//
// Why this beats live 5 s chunking: language detection runs on whole utterances
// (merged VAD/diarization turns up to ~25 s), is restricted to the languages you
// actually speak, and Hebrew is transcribed by the ivrit.ai fine-tune.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { MODELS } from './config.js';
import { transcribe } from './whisper.js';

const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');
const RATE = 16000;
const MAX_SEG = 25;

// A recorder that died mid-call leaves the WAV header's sizes at zero: set them from the file size so the audio is readable.
export function fixWavHeader(file) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r+');
  try {
    const h = Buffer.alloc(4096);
    fs.readSync(fd, h, 0, h.length, 0);
    if (h.toString('ascii', 0, 4) !== 'RIFF' || h.readUInt32LE(4) === size - 8) return;
    for (let o = 12; o + 8 <= h.length;) {
      const id = h.toString('ascii', o, o + 4);
      if (id === 'data') {
        const w = Buffer.alloc(4);
        w.writeUInt32LE(size - 8); fs.writeSync(fd, w, 0, 4, 4);
        w.writeUInt32LE(size - o - 8); fs.writeSync(fd, w, 0, 4, o + 4);
        return;
      }
      o += 8 + h.readUInt32LE(o + 4);
    }
  } finally { fs.closeSync(fd); }
}

export function to16k(src, dst) {
  if (!fs.existsSync(src) || fs.statSync(src).size < 1000) return null;
  fixWavHeader(src);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', src, dst]);
  return sherpa.readWave(dst).samples;
}

export function vadSegments(samples) {
  const vad = new sherpa.Vad({
    sileroVad: { model: MODELS.vad, threshold: 0.5, minSpeechDuration: 0.3, minSilenceDuration: 0.6, maxSpeechDuration: MAX_SEG, windowSize: 512 },
    sampleRate: RATE, debug: false, numThreads: 1,
  }, 120);
  const out = [];
  const drain = () => {
    while (!vad.isEmpty()) {
      const s = vad.front();
      vad.pop();
      out.push({ start: s.start / RATE, end: (s.start + s.samples.length) / RATE });
    }
  };
  for (let i = 0; i + 512 <= samples.length; i += 512) { vad.acceptWaveform(samples.subarray(i, i + 512)); drain(); }
  vad.flush(); drain();
  return out;
}

export function diarize(samples) {
  const sd = new sherpa.OfflineSpeakerDiarization({
    segmentation: { pyannote: { model: MODELS.segmentation }, numThreads: 4, debug: false },
    embedding: { model: MODELS.embedding, numThreads: 4, debug: false },
    clustering: { numClusters: -1, threshold: 0.75 },  // 0.6 split one person into many on real calls
    minDurationOn: 0.3, minDurationOff: 0.5,
  });
  return sd.process(samples).map((t) => ({ start: t.start, end: t.end, speaker: `S${t.speaker + 1}` }));
}

// Merge adjacent turns of the same speaker so language detection sees enough audio.
export function mergeTurns(turns, gap = 0.8, max = MAX_SEG) {
  const out = [];
  for (const t of [...turns].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && last.speaker === t.speaker && t.start - last.end <= gap && t.end - last.start <= max) last.end = Math.max(last.end, t.end);
    else out.push({ ...t });
  }
  return out;
}

// The room cluster that is you: closest to your learned voice, else whoever talks most.
export function pickMe(turns, mic, myVoice) {
  const secs = {}, audio = {};
  for (const t of turns) {
    secs[t.speaker] = (secs[t.speaker] || 0) + t.end - t.start;
    (audio[t.speaker] ||= []).push(mic.subarray(Math.floor(t.start * RATE), Math.ceil(t.end * RATE)));
  }
  const byTalk = Object.keys(secs).sort((a, b) => secs[b] - secs[a]);
  if (!myVoice) return byTalk[0];
  let best = byTalk[0], score = -1;
  for (const s of byTalk) {
    if (secs[s] < 2) continue;
    const c = cosine(embed(concat(audio[s].slice(0, 20))), myVoice);
    if (c > score) { score = c; best = s; }
  }
  return best;
}

let extractor;
export function embed(samples) {
  extractor ||= new sherpa.SpeakerEmbeddingExtractor({ model: MODELS.embedding, numThreads: 4, debug: false });
  const st = extractor.createStream();
  st.acceptWaveform({ samples, sampleRate: RATE });
  st.inputFinished?.();
  return Array.from(extractor.compute(st));
}

export const cosine = (a, b) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / (Math.sqrt(na * nb) || 1);
};

// Pick the language among the allowed ones with the highest probability.
export function pickLanguage(res, allowed) {
  const probs = res.language_probabilities || {};
  let best = null, bp = -1;
  for (const l of allowed) if ((probs[l] ?? -1) > bp) { best = l; bp = probs[l] ?? -1; }
  if (bp <= 0) {
    const det = (res.detected_language || '').slice(0, 2);
    best = allowed.includes(det) ? det : allowed[0];
  }
  return best;
}

const HALLUCINATIONS = [/^(thank you|thanks)( for watching)?[.!]*$/i, /^תודה( רבה)?[.!]*$/, /^(subtitles|כתוביות)/i, /^\[?(music|מוזיקה)\]?$/i, /^\.+$/, /^(you|bye([ -]bye)?)[.!?]*$/i, /^(dziękuję|спасибо|дякую)[.!]*$/i];
// Whisper loops on unclear audio ("X. X. X. X."): keep one copy of a phrase repeated back to back.
export const collapseRepeats = (t) => t.replace(/(.{3,80}?[.,!?]?\s+)\1{2,}/gu, '$1').replace(/(.{10,80}?[.,!?]?\s+)\1+/gu, '$1');

export const isHallucination = (text, res) => {
  const t = text.trim();
  if (!/[\p{L}\p{N}]/u.test(t) || /^[*\[(♪].*[*\])♪]$/.test(t)) return true;  // sound tags: *outro music*, [applause], (laughs)
  const seg = res.segments?.[0];
  const quiet = seg && (seg.no_speech_prob > 0.6 || seg.avg_logprob < -1.2);
  return HALLUCINATIONS.some((r) => r.test(t)) && (quiet || t.length < 15);
};

const trigrams = (s) => {
  const x = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const g = new Set();
  for (let i = 0; i < x.length - 2; i++) g.add(x.slice(i, i + 3));
  return g;
};
export const similarity = (a, b) => {
  const A = trigrams(a), B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let i = 0;
  for (const g of A) if (B.has(g)) i++;
  return i / Math.min(A.size, B.size);
};

// Mic picks up the call from speakers: drop mic lines that repeat what the system channel said.
export function dropEcho(lines) {
  const sys = lines.filter((l) => l.channel === 'system');
  return lines.filter((l) => l.channel !== 'mic' || !sys.some((s) => s.start < l.end + 1 && s.end > l.start - 1 && similarity(s.text, l.text) > 0.55));
}

// Short turns of call audio get wild language guesses (ja/pl/is for 3s of Hebrew):
// trust a turn's own guess only when confident, otherwise use that speaker's usual language.
export function chooseLanguage(res, allowed, prior, seconds = 99) {
  const best = pickLanguage(res, allowed);
  const probs = res.language_probabilities || {};
  const p = probs[best] ?? 0;
  const total = allowed.reduce((n, l) => n + (probs[l] ?? 0), 0);
  // under 2.5s ("okay", "נכון", "וואלה") detection is a guess, and a wrong guess makes whisper translate: keep the speaker's language
  if (prior && seconds < 2.5) return prior;
  // Hebrew full of English tech words reads as ~0.5-0.75 English on call audio: switch away from the speaker's usual language only when very sure
  const sure = p >= 0.85 && p / (total || 1) >= 0.9;
  return prior && prior !== best && !sure ? prior : best;
}

// The words decide when the script is unambiguous: Hebrew letters are Hebrew, Cyrillic is Russian/Ukrainian.
export function scriptLanguage(text, lang, allowed) {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (!letters) return lang;
  const share = (re) => (letters.match(re) || []).length / letters.length;
  if (share(/\p{Script=Hebrew}/gu) > 0.5 && allowed.includes('he')) return 'he';
  if (share(/\p{Script=Cyrillic}/gu) > 0.5) return ['ru', 'uk'].includes(lang) ? lang : allowed.find((l) => l === 'ru' || l === 'uk') || lang;
  if (share(/\p{Script=Latin}/gu) > 0.8 && !['en', 'fr', 'es', 'de'].includes(lang)) return allowed.includes('en') ? 'en' : lang;
  return lang;
}

// Clustering still over-splits people on noisy calls: fold voices that match, and tiny leftovers, into the main speakers.
export function mergeSpeakers(embeddings, seconds, same = 0.6) {
  const order = Object.keys(embeddings).sort((a, b) => (seconds[b] || 0) - (seconds[a] || 0));
  const kept = [], map = {};
  for (const s of order) {
    let best = null, score = -1;
    for (const k of kept) { const c = cosine(embeddings[s], embeddings[k]); if (c > score) { score = c; best = k; } }
    if (best && (score >= same || ((seconds[s] || 0) < 3 && score >= 0.3))) map[s] = best;
    else kept.push(s);
  }
  return map;
}

export function speakerLanguages(detected, allowed) {
  const score = {};
  const secs = {};
  for (const { turn, res } of detected) {
    const probs = res.language_probabilities || {};
    const d = turn.end - turn.start;
    // also score per channel: a diarization cluster with a few short turns has no reliable language of its own
    for (const key of [turn.speaker, 'channel:' + turn.channel]) {
      const w = score[key] ||= {};
      secs[key] = (secs[key] || 0) + d;
      for (const l of allowed) w[l] = (w[l] || 0) + (probs[l] || 0) * d;
    }
  }
  const top = (w) => Object.entries(w).sort((x, y) => y[1] - x[1])[0][0];
  const out = {};
  for (const { turn } of detected) {
    const ch = 'channel:' + turn.channel;
    out[turn.speaker] ??= secs[turn.speaker] >= 30 ? top(score[turn.speaker]) : top(score[ch]);
  }
  return out;
}

async function finishTurn({ turn, clip, res: first }, lang, settings, prevText) {
  let res = first;
  const prompt = [settings.vocabulary?.trim(), prevText.slice(-200)].filter(Boolean).join('. ');
  if (lang === 'he' && settings.hebrewModel) res = await transcribe(settings.hebrewFast || !fs.existsSync(MODELS.hebrewLarge) ? 'hebrew' : 'hebrewLarge', clip, 'he', prompt);
  else if (!(first.detected_language || first.language || '').startsWith(lang)) res = await transcribe('turbo', clip, lang, prompt);
  // drop bidi control chars and the stray leading comma/quote whisper adds after a prompt
  const text = collapseRepeats(res.text || '').replace(/[\u202A-\u202E\u200E\u200F]/g, '').replace(/\s+/g, ' ').trim().replace(/^[,."'\s]+/, '');
  if (isHallucination(text, res)) return null;
  return { ...turn, lang, text, clip };
}

export async function processMeeting(dir, settings, onProgress = () => {}) {
  onProgress(0.02, 'Converting audio');
  const mic = to16k(path.join(dir, 'mic.wav'), path.join(dir, 'mic16.wav'));
  const sys = to16k(path.join(dir, 'system.wav'), path.join(dir, 'system16.wav'));

  onProgress(0.08, 'Finding speakers');
  const turns = [];
  const sysTurns = sys && rms(sys) > 1e-4 ? diarize(sys) : [];
  for (const t of sysTurns) turns.push({ ...t, channel: 'system' });
  // no call audio = people in the room with you: split the mic by voice too
  const room = mic && !sysTurns.length ? diarize(mic) : [];
  if (new Set(room.map((t) => t.speaker)).size > 1) {
    const me = pickMe(room, mic, settings.myVoice);
    for (const t of room) turns.push({ ...t, speaker: t.speaker === me ? 'me' : t.speaker, channel: 'mic' });
  } else if (mic) for (const s of vadSegments(mic)) turns.push({ ...s, speaker: 'me', channel: 'mic' });
  const merged = [...mergeTurns(turns.filter((t) => t.channel === 'mic')), ...mergeTurns(turns.filter((t) => t.channel === 'system'))]
    .sort((a, b) => a.start - b.start);

  const allowed = settings.languages?.length ? settings.languages : ['he', 'en'];
  const detected = [];
  for (let i = 0; i < merged.length; i++) {
    onProgress(0.15 + 0.35 * (i / Math.max(1, merged.length)), `Detecting language ${i + 1}/${merged.length}`);
    const turn = merged[i];
    const src = turn.channel === 'mic' ? mic : sys;
    const clip = src.subarray(Math.floor(turn.start * RATE), Math.min(src.length, Math.ceil(turn.end * RATE)));
    if (clip.length < RATE * 0.4) continue;
    detected.push({ turn, clip, res: await transcribe('turbo', clip, allowed.length === 1 ? allowed[0] : 'auto') });
  }
  const usual = allowed.length > 1 ? speakerLanguages(detected, allowed) : {};

  const lines = [];
  const clips = {};
  let prev = '';
  for (let i = 0; i < detected.length; i++) {
    onProgress(0.5 + 0.4 * (i / Math.max(1, detected.length)), `Transcribing ${i + 1}/${detected.length}`);
    const d = detected[i];
    const lang = allowed.length === 1 ? allowed[0] : chooseLanguage(d.res, allowed, usual[d.turn.speaker], d.turn.end - d.turn.start);
    const r = await finishTurn(d, lang, settings, prev);
    if (!r) continue;
    (clips[r.speaker] ||= []).push(r.clip);
    delete r.clip;
    lines.push({ start: +r.start.toFixed(2), end: +r.end.toFixed(2), speaker: r.speaker, channel: r.channel, lang: r.lang, text: r.text });
    prev = r.text;
  }

  onProgress(0.92, 'Cleaning up');
  for (const l of lines) l.lang = scriptLanguage(l.text, l.lang, allowed);
  // fold over-split remote speakers together, judged by voice
  const secs = {}, probe = {};
  for (const [spk, cs] of Object.entries(clips)) {
    if (spk === 'me') continue;
    const all = concat(cs.slice(0, 20));
    secs[spk] = all.length / RATE;
    if (all.length > RATE * 0.5) probe[spk] = embed(all);
  }
  const map = mergeSpeakers(probe, secs);
  for (const l of lines) l.speaker = map[l.speaker] || l.speaker;
  for (const [from, to] of Object.entries(map)) { (clips[to] ||= []).push(...clips[from]); delete clips[from]; }
  const clean = dropEcho(lines);
  // one voice embedding per remote speaker, for recognising people across meetings
  const embeddings = {};
  for (const [spk, cs] of Object.entries(clips)) {
    if (spk === 'me') continue;
    const all = concat(cs.slice(0, 20));
    if (all.length > RATE * 2) embeddings[spk] = map[spk] || !probe[spk] ? embed(all) : probe[spk];
  }
  const duration = Math.max(mic?.length || 0, sys?.length || 0) / RATE;
  // on a call the mic is only you: learn your voice so in-room meetings can tell you apart
  const mine = sysTurns.length && concat((clips.me || []).slice(0, 30));
  const myVoice = mine && mine.length > RATE * 10 ? embed(mine) : null;
  return { transcript: clean, embeddings, duration, myVoice };
}

function concat(arrs) {
  const out = new Float32Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
function rms(s) {
  let t = 0;
  const step = 16;
  for (let i = 0; i < s.length; i += step) t += s[i] * s[i];
  return Math.sqrt(t / (s.length / step || 1));
}
