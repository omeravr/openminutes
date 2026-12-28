// First-run setup: everything the welcome wizard needs, so nobody has to open a terminal.
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { MODELS_DIR, OM_AUDIO, ROOT } from './config.js';
import { getSettings, setSettings } from './db.js';
import { bus } from './bus.js';
import { job } from './jobs.js';

const K2 = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
export const MODEL_SOURCES = [
  { id: 'turbo', label: 'Speech recognition (Whisper large-v3-turbo)', file: 'ggml-large-v3-turbo.bin', size: 1.62e9, url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin' },
  { id: 'hebrewLarge', label: 'Hebrew (ivrit.ai large-v3)', file: 'ggml-ivrit-large-v3.bin', size: 3.1e9, url: 'https://huggingface.co/ivrit-ai/whisper-large-v3-ggml/resolve/main/ggml-model.bin' },
  { id: 'hebrew', label: 'Hebrew, fast (ivrit.ai turbo)', file: 'ggml-ivrit-turbo.bin', size: 1.62e9, url: 'https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin' },
  { id: 'vad', label: 'Speech detection (Silero)', file: 'silero_vad.onnx', size: 2.2e6, url: `${K2}/asr-models/silero_vad.onnx` },
  { id: 'embedding', label: 'Voice recognition (CAM++)', file: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', size: 2.8e7, url: `${K2}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx` },
  { id: 'segmentation', label: 'Speaker turns (pyannote)', file: 'sherpa-onnx-pyannote-segmentation-3-0/model.onnx', size: 6e6, url: `${K2}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`, tar: true },
];

// the app's own PATH first (the release app ships whisper-server), then the user's login shell (claude, brew)
const which = (cmd) => {
  const hit = (process.env.PATH || '').split(':').map((d) => path.join(d, cmd)).find((f) => fs.existsSync(f));
  return hit ? Promise.resolve(hit) : new Promise((res) => execFile('/bin/zsh', ['-lc', `command -v ${cmd}`], (e, out) => res(e ? null : out.trim())));
};

// Register the Minuty MCP server with Claude Code and Codex when they are installed.
export async function connectAgents() {
  const mcp = path.join(ROOT, 'server/bin/openminutes-mcp.js');
  const out = {};
  const claude = await which('claude');
  if (claude) {
    await run(claude, ['mcp', 'remove', '-s', 'user', 'openminutes']);
    out.claude = (await run(claude, ['mcp', 'add', '-s', 'user', 'openminutes', '--', process.execPath, '--use-system-ca', mcp])) !== null;
  }
  const codex = await which('codex');
  if (codex) {
    await run(codex, ['mcp', 'remove', 'openminutes']);
    out.codex = (await run(codex, ['mcp', 'add', 'openminutes', '--', process.execPath, '--use-system-ca', mcp])) !== null;
  }
  return out;
}
// The app moved (OpenMinutes.app to Minuty.app): point an existing Claude/Codex MCP entry at the new path, once.
export async function refreshAgents() {
  if (!ROOT.includes('.app/') || getSettings().mcpRoot === ROOT) return;
  const mcp = path.join(ROOT, 'server/bin/openminutes-mcp.js');
  const claude = await which('claude');
  const entry = claude && (await run(claude, ['mcp', 'get', 'openminutes'], 20_000));
  if (entry && !entry.includes(mcp)) await connectAgents();
  setSettings({ mcpRoot: ROOT });
}

const run = (cmd, args, timeout = 60_000) => new Promise((res) => execFile(cmd, args, { timeout }, (e, out) => res(e ? null : out)));

const progress = {};  // model id -> { bytes, total, error, done }

export async function setupStatus() {
  const [engine, brew, claude, codex, perms, fullName, ollama] = await Promise.all([
    which('whisper-server'), which('brew'), which('claude'), which('codex'), run(OM_AUDIO, ['permissions']), run('/usr/bin/id', ['-F']),
    fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1500) }).then((r) => (r.ok ? r.json() : null), () => null),
  ]);
  const s0 = getSettings();
  const localAI = !!ollama?.models?.some((m) => m.name === s0.localModel || m.name === `${s0.localModel}:latest`);
  let p = {};
  try { p = JSON.parse(perms || '{}'); } catch {}
  let claudeLoggedIn = false;
  if (claude) try { claudeLoggedIn = !!JSON.parse(await run(claude, ['auth', 'status'], 15_000) || '{}').loggedIn; } catch {}
  // AVAuthorizationStatus / EKAuthorizationStatus: 0 not asked, 1 restricted, 2 denied, 3 granted (EventKit 4 = write only)
  const state = (v) => (v === 3 ? 'granted' : v === 0 || v === undefined ? 'ask' : 'denied');
  const s = getSettings();
  return {
    done: !!s.setupDone,
    name: s.myName || (fullName || os.userInfo().username).trim().split(/\s+/)[0],
    engine: !!engine, brew: !!brew, claude: !!claude, claudeLoggedIn, claudeInstalling: !!installingClaude, codex: !!codex, ollama: !!ollama, localAI, localAIInstalling: !!installingLocal,
    permissions: { accessibility: p.accessibility ? 'granted' : 'ask', microphone: state(p.microphone), calendar: state(p.calendar), systemAudio: p.systemAudio === 0 || (p.systemAudio == null || p.systemAudio === -1) && s.systemAudioOk ? 'granted' : p.systemAudio === 1 ? 'denied' : 'ask' },
    models: MODEL_SOURCES.map((m) => ({ id: m.id, label: m.label, size: m.size, present: fs.existsSync(path.join(MODELS_DIR, m.file)), ...progress[m.id] })),
  };
}

let downloading = null;
export function downloadModels() {
  downloading ||= job('models', 'Downloading speech models', async (set) => {
    fs.mkdirSync(MODELS_DIR, { recursive: true });
    // small models first: transcription can't start without them, and they take seconds
    for (const m of [...MODEL_SOURCES].sort((a, b) => a.size - b.size)) {
      const dest = path.join(MODELS_DIR, m.file);
      if (fs.existsSync(dest)) continue;
      set(m.label);
      try { await fetchTo(m, dest); progress[m.id] = { done: true }; }
      catch (e) { progress[m.id] = { error: String(e.message || e) }; }
      bus.emit('setup', { model: m.id, ...progress[m.id] });
    }
  }).finally(() => { downloading = null; installLocalAI(); });  // local AI last: biggest, and only a backup for summaries
  return { started: true };
}

const missingModels = () => MODEL_SOURCES.filter((m) => !fs.existsSync(path.join(MODELS_DIR, m.file)));

// Setup can be skipped or closed mid-download: fetch whatever is missing before transcribing.
export async function ensureModels() {
  if (!missingModels().length) return;
  downloadModels();
  await downloading;
  const left = missingModels();
  if (left.length) throw new Error(`Could not download ${left.map((m) => m.label).join(', ')}. Check the internet connection, then Try again.`);
}

const fileSize = (f) => (fs.existsSync(f) ? fs.statSync(f).size : 0);

// Big files download as 8 parallel byte ranges: office proxies throttle each connection, not the total.
export async function fetchTo(m, dest, parts = 8) {
  const tmp = path.join(MODELS_DIR, `.${path.basename(m.url)}.part`);
  const total = await fetch(m.url, { method: 'HEAD', redirect: 'follow' }).then((r) => (r.headers.get('accept-ranges') === 'bytes' ? Number(r.headers.get('content-length')) : 0)).catch(() => 0);
  const n = total > 64e6 || (total && parts !== 8) ? parts : 1;
  const chunk = Math.ceil(total / n);
  const ranges = n === 1 ? [{ file: tmp, from: 0, to: null }]
    : Array.from({ length: n }, (_, i) => ({ file: `${tmp}${i}`, from: i * chunk, to: Math.min(total, (i + 1) * chunk) - 1 }));
  let last = 0;
  const tick = () => {
    if (Date.now() - last < 500) return;
    last = Date.now();
    progress[m.id] = { bytes: ranges.reduce((sum, r) => sum + fileSize(r.file), 0), total: total || m.size };
    bus.emit('setup', { model: m.id, ...progress[m.id] });
  };
  await Promise.all(ranges.map(async (r) => {
    for (let attempt = 1; ; attempt++) {
      try { return await fetchRange(m.url, r, tick); }
      catch (e) { if (attempt >= 5) throw e; await new Promise((res) => setTimeout(res, 3000 * attempt)); }
    }
  }));
  if (n > 1) {
    for (const [i, r] of ranges.entries()) await pipeline(fs.createReadStream(r.file), fs.createWriteStream(tmp, { flags: i ? 'a' : 'w' }));
    if (fileSize(tmp) !== total) throw new Error('download incomplete');
    for (const r of ranges) fs.rmSync(r.file);
  }
  if (m.tar) {
    await new Promise((res, rej) => execFile('tar', ['xjf', tmp, '-C', MODELS_DIR], (e) => (e ? rej(e) : res())));
    fs.rmSync(tmp);
  } else fs.renameSync(tmp, dest);
}

// downloads bytes from..to (to null = end of file) into file, resuming what is there; aborts after 60s without data so the caller retries
async function fetchRange(url, { file, from, to }, tick) {
  const have = fileSize(file);
  if (to != null && have >= to - from + 1) return;
  const ac = new AbortController();
  let stall = setTimeout(() => ac.abort(new Error('download stalled')), 60_000);
  let out;
  try {
    const ranged = have || to != null;
    const r = await fetch(url, { redirect: 'follow', signal: ac.signal, headers: ranged ? { range: `bytes=${from + have}-${to ?? ''}` } : {} });
    if (r.status === 416) return;  // partial file is already complete
    if (!r.ok || !r.body) throw new Error(`download failed (${r.status})`);
    if (to != null && r.status !== 206) throw new Error('server ignored the byte range');
    const len = Number(r.headers.get('content-length'));
    out = fs.createWriteStream(file, { flags: r.status === 206 ? 'a' : 'w' });  // 200 = server ignored the range: start over
    let got = 0;
    for await (const chunk of r.body) {
      clearTimeout(stall); stall = setTimeout(() => ac.abort(new Error('download stalled')), 60_000);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
      tick();
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    if (len && got < len) throw new Error('download cut short');
  } finally {
    clearTimeout(stall);
    if (out && !out.writableEnded) await new Promise((res) => out.end(res));  // flush before a retry appends
  }
}

// Claude Code via its official installer (no Homebrew or Node needed); streams output like the engine install
let installingClaude = null;
export function installClaude() {
  if (installingClaude) return { started: true };
  installingClaude = spawn('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], { env: { ...process.env, HOME: os.homedir() } });
  const line = (d) => bus.emit('setup', { claude: 'installing', line: String(d).trim().split('\n').pop() });
  installingClaude.stdout.on('data', line);
  installingClaude.stderr.on('data', line);
  installingClaude.on('exit', (code) => { installingClaude = null; bus.emit('setup', { claude: code === 0 ? 'done' : 'failed' }); });
  return { started: true };
}

// Local AI as a backup for summaries: Ollama.app into ~/Applications (no admin needed), then the model.
let installingLocal = null;
export function installLocalAI() {
  installingLocal ||= job('local-ai', 'Installing local AI', async (set) => {
    const OLLAMA = 'http://127.0.0.1:11434';
    const up = () => fetch(OLLAMA).then((r) => r.ok, () => false);
    if (!(await up())) {
      const app = ['/Applications/Ollama.app', path.join(os.homedir(), 'Applications/Ollama.app')].find((a) => fs.existsSync(a));
      if (!app) {
        set('Downloading Ollama');
        const zip = path.join(os.tmpdir(), 'Ollama-darwin.zip');
        const r = await fetch('https://ollama.com/download/Ollama-darwin.zip');
        if (!r.ok) throw new Error(`Ollama download failed: ${r.status}`);
        await pipeline(r.body, fs.createWriteStream(zip));
        fs.mkdirSync(path.join(os.homedir(), 'Applications'), { recursive: true });
        await new Promise((ok, no) => execFile('ditto', ['-xk', zip, path.join(os.homedir(), 'Applications')], (e) => (e ? no(e) : ok())));
        fs.rmSync(zip, { force: true });
      }
      set('Starting Ollama');
      execFile('open', ['-g', '-a', app || path.join(os.homedir(), 'Applications/Ollama.app')]);
      for (let i = 0; i < 60 && !(await up()); i++) await new Promise((ok) => setTimeout(ok, 1000));
      if (!(await up())) throw new Error('Ollama did not start. Open it once from Applications.');
    }
    const model = getSettings().localModel;
    const r = await fetch(`${OLLAMA}/api/pull`, { method: 'POST', body: JSON.stringify({ model, stream: true }) });
    if (!r.ok) throw new Error(`Model download failed: ${r.status}`);
    let buf = '', last = '';
    for await (const chunk of r.body) {
      buf += Buffer.from(chunk).toString();
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const j = JSON.parse(buf.slice(0, i) || '{}');
        if (j.error) throw new Error(j.error);
        const pct = j.total ? `${Math.round((100 * (j.completed || 0)) / j.total)}%` : '';
        const d = `Downloading ${model} ${pct}`.trim();
        if (d !== last) { last = d; set(d); bus.emit('setup', { localAI: 'installing', line: d }); }
      }
    }
    bus.emit('setup', { localAI: 'done' });
  }).catch((e) => { bus.emit('setup', { localAI: 'failed', line: String(e.message || e) }); }).finally(() => { installingLocal = null; });
  return { started: true };
}

// runs the Claude sign-in in a Terminal window (it needs one to finish); the wizard polls auth status until it flips
export async function loginClaude() {
  const claude = await which('claude');
  if (!claude) throw new Error('Install Claude Code first');
  execFile('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(`'${claude}' auth login`)}`, '-e', 'tell application "Terminal" to activate']);
  return { started: true };
}

// whisper.cpp via Homebrew; streams its output so the wizard can show it is alive
let installing = null;
export async function installEngine() {
  if (installing) return { started: true };
  const brew = await which('brew');
  if (!brew) return { error: 'Homebrew is needed first: see https://brew.sh' };
  installing = spawn(brew, ['install', 'whisper-cpp'], { env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' } });
  const line = (d) => bus.emit('setup', { engine: 'installing', line: String(d).trim().split('\n').pop() });
  installing.stdout.on('data', line); installing.stderr.on('data', line);
  installing.on('exit', (code) => { installing = null; bus.emit('setup', { engine: code === 0 ? 'done' : 'failed' }); });
  return { started: true };
}

export async function requestPermission(kind) {
  if (!['mic', 'calendar', 'system', 'accessibility'].includes(kind)) return { error: 'unknown permission' };
  if (kind === 'accessibility') execFile('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility']);
  const out = await run(OM_AUDIO, ['request', kind], 300_000);  // waits for the user to answer the macOS prompt
  let granted = false;
  try { granted = !!JSON.parse(out.trim().split('\n').pop()).granted; } catch {}
  if (kind === 'system') setSettings({ systemAudioOk: granted });
  return { kind, granted };
}
