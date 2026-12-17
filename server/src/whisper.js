import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { MODELS, WHISPER_PORTS } from './config.js';

const procs = {};
const ready = {};

// Lazily start one whisper-server per model and keep it loaded (Metal, ~1.6 GB each).
export function ensureServer(name) {
  if (ready[name]) return ready[name];
  const model = MODELS[name];
  if (!fs.existsSync(model)) throw new Error(`model missing: ${model}`);
  const port = WHISPER_PORTS[name];
  ready[name] = (async () => {
    if (!(await alive(port))) {
      procs[name] = spawn('whisper-server', ['-m', model, '--port', String(port), '--host', '127.0.0.1', '-l', 'auto', '-t', '8'], { stdio: 'ignore' });
      procs[name].on('exit', () => { delete ready[name]; delete procs[name]; });
      for (let i = 0; i < 120 && !(await alive(port)); i++) await new Promise((r) => setTimeout(r, 500));
      if (!(await alive(port))) throw new Error(`whisper-server ${name} did not start`);
    }
    return port;
  })();
  ready[name].catch(() => delete ready[name]);
  return ready[name];
}

async function alive(port) {
  try { await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) }); return true; } catch { return false; }
}

export function stopServers() {
  for (const p of Object.values(procs)) p.kill();
}

// 16 kHz mono Float32 -> PCM16 WAV buffer
export function wavBuffer(samples, rate = 16000) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return buf;
}

// Transcribe one segment. language: 'auto' or ISO code. Returns whisper verbose_json.
export async function transcribe(name, samples, language = 'auto', prompt = '', tries = 0) {
  const port = await ensureServer(name);
  const form = new FormData();
  form.append('file', new Blob([wavBuffer(samples)], { type: 'audio/wav' }), 'seg.wav');
  form.append('response_format', 'verbose_json');
  form.append('language', language);
  form.append('temperature', '0');
  if (prompt) form.append('prompt', prompt);
  // another process (a parallel processing job) may have stopped the shared server: start it again (a dying server can still look alive for a moment, so retry a few times)
  const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form }).catch((e) => {
    if (tries >= 3) throw e;
    delete ready[name];
    return null;
  });
  if (!r) { await new Promise((ok) => setTimeout(ok, 1000)); return transcribe(name, samples, language, prompt, tries + 1); }
  if (!r.ok) throw new Error(`whisper ${name} ${r.status}`);
  return r.json();
}
