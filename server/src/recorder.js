// Recording + meeting detection (signal: which apps hold the microphone).
import { spawn, execFile } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { OM_AUDIO, RECORDINGS_DIR, MEETING_APPS } from './config.js';
import { getSettings, db } from './db.js';
import { currentEvent } from './calendar.js';
import { createMeeting, updateMeeting, runProcessing, getMeeting, recentParts, mergeMeetings } from './meetings.js';
import { bus } from './bus.js';
import { startLive, stopLive } from './live.js';

const IGNORE = /whisp|wispr|dictat|handy|openminutes|claude/i;  // dictation apps and ourselves hold the mic without being a call
const STOP_GRACE_MS = 30_000;   // call app must release the mic this long before auto-stop
const MAX_MS = 4 * 3600_000;

const state = { recording: null, proc: null, micApps: [], prompted: new Set(), lastSeenApp: 0, watch: null };

export const status = () => ({
  recording: state.recording && { meetingId: state.recording.meetingId, title: state.recording.title, app: state.recording.app, startedAt: state.recording.startedAt, auto: state.recording.autoStop, paused: !!state.recording.paused, pausedMs: state.recording.pausedMs || 0, pausedAt: state.recording.pausedAt || null },
  micApps: state.micApps,
});
const publish = () => bus.emit('status', status());

// Mic is usually held by a helper process (com.tinyspeck.slackmacgap.helper, com.google.Chrome.helper.Renderer): match by bundle prefix.
export const appFor = (bundle) => {
  if (!bundle || IGNORE.test(bundle)) return null;
  const hit = Object.keys(MEETING_APPS).find((b) => bundle === b || bundle.startsWith(b + '.'));
  return hit ? MEETING_APPS[hit] : null;
};
const meetingApp = (procs) => procs.map((p) => appFor(p.bundle)).find(Boolean) || null;

// Who is on the call: the call app's window titles and visible text (Accessibility), gathered while recording.
// Kept per meeting as `ctx:<id>`; the summary uses it to name speakers when nobody says a name.
function captureContext(meetingId, app) {
  const bundle = Object.keys(MEETING_APPS).find((b) => MEETING_APPS[b] === app);
  if (!bundle) return;
  execFile(OM_AUDIO, ['context', bundle], { timeout: 15000 }, (e, out) => {
    let j; try { j = JSON.parse(out); } catch { return console.log('context failed', e?.message || out); }
    if (!j.trusted) return console.log('context: no Accessibility permission');
    const key = `ctx:${meetingId}`;
    const old = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '{"titles":[],"text":[]}');
    const merge = (a, b) => [...new Set([...a, ...(b || [])])].slice(0, 600);
    db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify({ titles: merge(old.titles, j.titles), text: merge(old.text, j.text) }));
  });
}

export function startRecording({ source = 'manual', app = null, continueOf = null } = {}) {
  if (state.recording) return status();
  state.dialog?.kill();  // started another way: close the "Record?" prompt
  app ||= state.micApps.map(appFor).find(Boolean) || null;  // call already running when started by hand
  const ev = currentEvent();
  const cont = continueOf && getMeeting(continueOf);
  const title = cont?.title || ev?.title || `${app ? `${app} call` : 'Meeting'} ${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`;
  const startedAt = new Date().toISOString();
  const dir = path.join(RECORDINGS_DIR, startedAt.replace(/[:.]/g, '-'));
  const m = createMeeting({ title, source, app, event: ev, audioDir: dir });
  const proc = spawn(OM_AUDIO, ['record', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  state.proc = proc;
  state.recording = { meetingId: m.id, continueOf: cont?.id, title, app, startedAt, autoStop: !!app && getSettings().autoStop, eventEnd: ev?.end };
  state.lastSeenApp = Date.now();
  startLive(m.id, dir);
  if (app) {
    setTimeout(() => state.recording?.meetingId === m.id && captureContext(m.id, app), 15000);
    state.ctxTimer = setInterval(() => state.recording?.meetingId === m.id && captureContext(m.id, app), 60000);
  }
  readline.createInterface({ input: proc.stdout }).on('line', (l) => {
    try { const j = JSON.parse(l); if (j.type === 'warn') bus.emit('toast', { kind: 'warn', text: j.message }); } catch {}
  });
  proc.on('exit', () => {
    const rec = state.recording;
    state.recording = null; state.proc = null;
    clearInterval(state.ctxTimer);
    publish();
    if (rec) stopLive(rec.meetingId);
    if (rec) {
      const m = updateMeeting(rec.meetingId, { ended_at: new Date().toISOString(), status: 'processing' });
      const earlier = recentParts(m);
      if (rec.continueOf) mergeMeetings([rec.continueOf, m.id], { contiguous: true });
      else if (earlier.length) mergeMeetings([...earlier, m.id]); else runProcessing(m.id);
    }
  });
  notify('Recording started', title);
  publish();
  return status();
}

// om-audio writes silence while paused, so the timeline (and transcript timestamps) stay true
export function togglePause() {
  if (!state.proc || !state.recording) return status();
  state.proc.kill('SIGUSR1');
  const r = state.recording;
  r.paused = !r.paused;
  if (r.paused) r.pausedAt = new Date().toISOString();
  else { r.pausedMs = (r.pausedMs || 0) + (Date.now() - Date.parse(r.pausedAt)); r.pausedAt = null; }
  publish();
  return status();
}

export function stopRecording() {
  if (state.proc) state.proc.kill('SIGINT');
  return status();
}

function notify(title, text) {
  execFile('osascript', ['-e', `display notification ${JSON.stringify(text)} with title ${JSON.stringify(`OpenMinutes: ${title}`)}`]);
}

function promptRecord(app) {
  const ev = currentEvent();
  const msg = `${app} is using your microphone${ev ? ` (${ev.title})` : ''}. Record and transcribe this meeting?`;
  if (state.recording) return;
  state.dialog = execFile('osascript', ['-e', `display dialog ${JSON.stringify(msg)} with title "OpenMinutes" buttons {"Not now", "Record"} default button "Record" giving up after 45`],
    (err, out) => { if (!err && out.includes('Record') && !state.recording) startRecording({ source: 'detected', app }); });
}

function onMic(procs) {
  state.micApps = procs.map((p) => p.bundle).filter(Boolean);
  const app = meetingApp(procs);
  const s = getSettings();
  state.callApp = app;
  if (app) state.lastSeenApp = Date.now();
  if (app && !state.recording && s.autoRecord !== 'off') {
    const key = `${app}:${new Date().toISOString().slice(0, 13)}`;  // ask at most once per app per hour
    if (!state.prompted.has(key)) {
      state.prompted.add(key);
      if (s.autoRecord === 'always') startRecording({ source: 'detected', app });
      else promptRecord(app);
    }
  }
  if (app && state.recording && !state.recording.app) { state.recording.app = app; state.recording.autoStop = s.autoStop; }
  publish();
}

setInterval(() => {
  const r = state.recording;
  if (!r) return;
  if (state.callApp) state.lastSeenApp = Date.now();  // watcher only reports changes, so a steady call must count as still seen
  const age = Date.now() - Date.parse(r.startedAt);
  const callGone = Date.now() - state.lastSeenApp > STOP_GRACE_MS;
  // no call app seen (in-room meeting or missed detection): fall back to calendar end + 5 min
  const eventOver = !r.app && r.eventEnd && getSettings().autoStop && Date.now() > Date.parse(r.eventEnd) + 5 * 60_000;
  if ((r.autoStop && callGone) || eventOver) { console.log('auto-stop', callGone ? 'call ended' : 'calendar event over', r.app || '', new Date().toISOString()); notify('Meeting ended', 'Stopped recording, transcribing now'); stopRecording(); }
  else if (age > MAX_MS) stopRecording();
}, 5000).unref();

export function startWatcher() {
  const p = spawn(OM_AUDIO, ['watch'], { stdio: ['ignore', 'pipe', 'ignore'] });
  state.watch = p;
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    try { const j = JSON.parse(l); if (j.type === 'mic') onMic(j.processes); } catch {}
  });
  p.on('exit', () => setTimeout(startWatcher, 5000));
}

export function shutdown() {
  stopRecording();
  state.watch?.removeAllListeners('exit');
  state.watch?.kill();
}
