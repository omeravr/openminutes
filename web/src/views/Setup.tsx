import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, Users, Copy, Loader2, Mic, Calendar, Volume2, Sparkles, Cloud, Lock, AudioLines, Download, PartyPopper, Hand, HardDrive, Terminal, Phone } from 'lucide-react';
import { api, useApi, useEvent, useFlash, fmtDate, fmtTime } from '../api';
import { toast } from '../App';
import { CalendarPicker } from './Settings';

type Perm = 'granted' | 'ask' | 'denied';

// opens a web page in the default browser or a System Settings pane, from setup or Settings
const PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_';
export const LINKS = {
  mic: `${PANE}Microphone`, calendar: `${PANE}Calendars`, system: `${PANE}ScreenCapture`, accessibility: `${PANE}Accessibility`,
  claudeConnectors: 'https://claude.ai/settings/connectors',
  googleCalendar: 'https://calendar.google.com/calendar/r/settings',
  outlookPublish: 'https://outlook.office.com/calendar/options/calendar/SharedCalendars',
};
export const openLink = (url: string) => api('/open', { body: { url } }).catch((e) => toast(e.message));
export const LinkBtn = ({ url, children }: { url: string; children: ReactNode }) => <button className="btn sm ghost" onClick={() => openLink(url)}>{children}</button>;
type Model = { id: string; label: string; size: number; present: boolean; bytes?: number; total?: number; done?: boolean; error?: string };
type Status = { done: boolean; name: string; engine: boolean; brew: boolean; claude: boolean; claudeLoggedIn?: boolean; claudeInstalling?: boolean; codex: boolean; ollama: boolean; localAI?: boolean; localAIInstalling?: boolean; permissions: { microphone: Perm; calendar: Perm; systemAudio: Perm; accessibility?: Perm }; models: Model[] };

const STEPS = ['welcome', 'install', 'permissions', 'calendar', 'ai', 'backup', 'done'] as const;
type Step = (typeof STEPS)[number];
const BREW = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const have = (m: Model) => m.present || !!m.done;

// Google / Outlook / Exchange through macOS Internet Accounts; used by the setup wizard and Settings
// Optional: macOS returns at once and opens System Settings > Accessibility, so the user flips it on and checks again
export function AccessibilityRow() {
  const [state, setState] = useState<Perm | null>(null);
  const [asked, setAsked] = useState(false);
  const load = () => api<Status>('/setup').then((x) => setState(x.permissions.accessibility || 'ask')).catch(() => {});
  useEffect(() => { load(); }, []);
  // after Allow, watch for the switch in System Settings so nobody has to come back and click
  useEffect(() => { if (!asked || state === 'granted') return; const t = setInterval(load, 2000); return () => clearInterval(t); }, [asked, state]);
  if (!state) return null;
  return (
    <div className="setup-row">
      <div className="setup-ico"><Users size={16} /></div>
      <div className="grow">
        <div className="t">Know who's on the call</div>
        <div className="d">{asked && state !== 'granted'
          ? <>In System Settings &gt; Privacy &amp; Security &gt; Accessibility, turn on OpenMinutes (or add it with +). This updates by itself. <LinkBtn url={LINKS.accessibility}>Open Accessibility settings</LinkBtn></>
          : 'Reads names from the Zoom, Teams or Slack call window so speakers get real names. Optional.'}</div>
      </div>
      {state === 'granted'
        ? <span className="setup-ok"><Check size={14} strokeWidth={3} /></span>
        : <button className="btn sm" onClick={() => api('/setup/permission/accessibility', { method: 'POST' }).catch(() => {}).then(() => setAsked(true))}>Allow</button>}
    </div>
  );
}

// Backup AI on this Mac: summaries keep working when Claude is missing, signed out or out of credit
export function LocalAIRow({ local }: { local: boolean }) {
  const { data: st, reload } = useApi<Status>('/setup');
  const [line, setLine] = useState('');
  const [err, setErr] = useState('');
  useEvent('setup', (d) => {
    if (d.localAI === 'installing') setLine(d.line || '');
    if (d.localAI === 'done') { setLine(''); reload(); }
    if (d.localAI === 'failed') { setLine(''); setErr(d.line || 'Install failed'); reload(); }
  });
  if (!st) return null;
  const busy = !!line || st.localAIInstalling;
  return (
    <div className="setup-row" style={{ marginTop: 10 }}>
      <div className="setup-ico"><Lock size={16} /></div>
      <div className="grow">
        <div className="t">{local ? 'Local AI' : 'Backup AI on this Mac'}</div>
        <div className="d">{st.localAI ? 'Installed and ready. Nothing leaves this Mac.'
          : local ? 'Needs Ollama (free) and a model, about 5 to 18 GB. One click installs both.'
          : 'Writes the summary when Claude is not available. Free, about 5 to 18 GB. Optional.'}</div>
        {busy && <div className="d row" style={{ gap: 6, marginTop: 8 }}><Loader2 size={13} className="spin" />{line || 'Installing...'}</div>}
        {err && !busy && <div className="d" style={{ color: 'var(--red)', marginTop: 8 }}>{err}</div>}
      </div>
      {st.localAI ? <span className="setup-ok"><Check size={14} strokeWidth={3} /></span>
        : <button className="btn sm primary" disabled={busy} onClick={() => { setErr(''); api('/setup/local-ai/install', { method: 'POST' }).then(() => setLine('Starting...')).catch((e) => setErr(e.message)); }}>
            <Download size={13} />{busy ? 'Installing' : 'Install'}</button>}
    </div>
  );
}

export function WorkOutlookSettings({ on, save }: { on: boolean; save: (patch: any) => Promise<any> }) {
  const { data: st, reload } = useApi<Status>('/setup');
  return st ? <WorkOutlook st={st} reload={reload} on={on} save={save} /> : null;
}

// Work Outlook through Claude, as a checklist: install Claude, sign in, connect Microsoft 365, turn on
function WorkOutlook({ st, reload, on, save }: { st: Status; reload: () => void; on: boolean; save: (patch: any) => Promise<any> }) {
  const [line, setLine] = useState<string | null>(st.claudeInstalling ? '' : null);
  const [waiting, setWaiting] = useState(false);
  useEvent('setup', (d) => { if (d.claude === 'installing') setLine(d.line || ''); if (d.claude === 'done' || d.claude === 'failed') { setLine(null); reload(); } });
  // signing in happens in the browser: poll until Claude reports it
  useEffect(() => { if (!waiting || st.claudeLoggedIn) return; const t = setInterval(reload, 3000); return () => clearInterval(t); }, [waiting, st.claudeLoggedIn]);
  const step = (done: boolean, title: string, action: ReactNode) => (
    <div className="setup-mrow"><span className="grow">{title}</span>{done ? <Check size={14} className="setup-green" /> : action}</div>
  );
  return (
    <div className="setup-row" style={{ alignItems: 'flex-start', display: 'block' }}>
      <div className="t">Work Outlook (through Claude)</div>
      <div className="d">For work calendars your company keeps locked down. Read only.</div>
      <div className="setup-list" style={{ marginTop: 10 }}>
        {step(st.claude, '1. Install Claude', line !== null
          ? <span className="row small muted" style={{ gap: 6, maxWidth: 260 }}><Loader2 size={13} className="spin" /><span className="ellipsis">{line || 'Installing'}</span></span>
          : <button className="btn sm primary" onClick={() => api('/setup/claude/install', { method: 'POST' }).then(() => setLine(''))}>Install</button>)}
        {step(st.claudeLoggedIn, '2. Sign in to Claude', !st.claude ? <span className="faint small">after step 1</span>
          : waiting ? <span className="row small muted" style={{ gap: 6 }}><Loader2 size={13} className="spin" />Finish in the browser</span>
          : <button className="btn sm primary" onClick={() => api('/setup/claude/login', { method: 'POST' }).then(() => setWaiting(true)).catch((e) => toast(e.message))}>Sign in</button>)}
        {step(false, '3. Connect Microsoft 365 in Claude', <button className="btn sm" disabled={!st.claudeLoggedIn} onClick={() => openLink(LINKS.claudeConnectors)}>Open connectors</button>)}
      </div>
      {st.claudeLoggedIn && <OutlookViaClaude on={on} save={save} />}
    </div>
  );
}

function OutlookViaClaude({ on, save }: { on: boolean; save: (patch: any) => Promise<any> }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const toggle = async (v: boolean) => {
    await save({ outlookViaClaude: v });
    setMsg(null);
    if (!v) return;
    setBusy(true);
    try {
      const r = await api<any>('/calendar/sync', { method: 'POST' });
      setMsg(r.outlook && !r.errors?.length ? { ok: true, text: `Connected. Found ${r.count} events.` } : { ok: false, text: r.errors?.join(' ') || 'Claude could not read Outlook.' });
    } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  return (
    <div className="setup-row" style={{ alignItems: 'flex-start' }}>
      <div className="grow">
        <div className="t">4. Turn on</div>
        <div className="d">Reads your Outlook hourly. Turning it on checks the connection.</div>
        {busy && <div className="d row" style={{ gap: 6, marginTop: 8 }}><Loader2 size={13} className="spin" />Reading your Outlook through Claude, about a minute...</div>}
        {msg?.ok && <div className="d setup-green" style={{ marginTop: 8 }}>{msg.text}</div>}
        {msg && !msg.ok && <div className="d" style={{ marginTop: 8 }}>
          <div style={{ color: 'var(--red)' }}>{msg.text}</div>
          <div style={{ marginTop: 6 }}>Connect Microsoft 365 to Claude with your work account, then turn this off and on again.</div>
          <button className="btn sm" style={{ marginTop: 8 }} onClick={() => openLink(LINKS.claudeConnectors)}>Open Claude connectors</button>
        </div>}
      </div>
      <input type="checkbox" className="toggle" checked={on} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
    </div>
  );
}

export function ConnectCalendar() {
  const [perm, setPerm] = useState<Perm | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const loadPerm = () => api<Status>('/setup').then((x) => setPerm(x.permissions.calendar)).catch(() => {});
  useEffect(() => { loadPerm(); }, []);
  const run = async (k: string, f: () => Promise<any>) => { setBusy(k); setMsg(''); try { await f(); } catch (e: any) { setMsg(e.message); } setBusy(''); };
  const check = () => run('check', async () => {
    await api('/calendar/sync', { method: 'POST', body: { force: false } });
    const now = Date.now(), evs = await api<any[]>(`/calendar?from=${new Date(now).toISOString()}&to=${new Date(now + 14 * 86400e3).toISOString()}`);
    setMsg(evs.length ? `Found ${evs.length} upcoming event${evs.length === 1 ? '' : 's'} in the next two weeks.` : 'No upcoming events found yet. Make sure Calendars is turned on for the account, then try again.');
  });
  return (
    <div className="setup-row" style={{ alignItems: 'flex-start' }}>
      <div className="setup-ico"><Calendar size={16} /></div>
      <div className="grow">
        <div className="t">Connect Google or Outlook calendar</div>
        <div className="d">Add your Google, Outlook or Exchange account in macOS Internet Accounts, turn on Calendars, and OpenMinutes picks it up automatically.</div>
        <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
          {perm && perm !== 'granted' && <button className="btn sm primary" disabled={!!busy} onClick={() => run('perm', async () => { await api('/setup/permission/calendar', { method: 'POST' }); await loadPerm(); })}>{busy === 'perm' && <Loader2 size={13} className="spin" />}Allow calendar access</button>}
          <button className={`btn sm ${perm === 'granted' ? 'primary' : ''}`} disabled={!!busy} onClick={() => run('open', () => api('/setup/open-accounts', { method: 'POST' }))}>Open Internet Accounts</button>
          <button className="btn sm ghost" disabled={!!busy} onClick={check}>{busy === 'check' && <Loader2 size={13} className="spin" />}I've added it</button>
        </div>
        {perm === 'denied' && <div className="d" style={{ marginTop: 8 }}>Calendar access is turned off. Turn on OpenMinutes in System Settings &gt; Privacy &amp; Security &gt; Calendars. <LinkBtn url={LINKS.calendar}>Open Calendar settings</LinkBtn></div>}
        {busy === 'check' && <div className="d" style={{ marginTop: 8 }}>Checking your calendars...</div>}
        {msg && <div className="d" style={{ marginTop: 8 }}>{msg}</div>}
      </div>
    </div>
  );
}

// One question: where does your calendar live? Then only that path's steps.
function CalendarStep({ st, s, save, reload }: { st: Status; s: any; save: (patch: any) => Promise<any>; reload: () => void }) {
  const [pick, setPick] = useState<'mac' | 'google' | 'outlook' | null>(s.outlookViaClaude ? 'outlook' : s.icsUrl ? 'google' : null);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [watching, setWatching] = useState(false);
  // after Open, watch the clipboard: the moment they copy the link in the browser, it connects by itself
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(async () => {
      const { url } = await api<{ url: string }>('/clipboard/calendar-link').catch(() => ({ url: '' }));
      if (url && url !== s.icsUrl) { setWatching(false); toast('Found your calendar link, connecting'); saveLink(url); }
    }, 1500);
    return () => clearInterval(t);
  }, [watching]);
  const upcoming = async () => {
    const now = Date.now();
    const evs = await api<any[]>(`/calendar?from=${new Date(now).toISOString()}&to=${new Date(now + 14 * 86400e3).toISOString()}`);
    setCount(evs.length);
  };
  useEffect(() => { if (st.permissions.calendar === 'granted' || s.icsUrl || s.outlookViaClaude) upcoming().catch(() => {}); }, []);
  const saveLink = async (url: string) => {
    if (url === (s.icsUrl || '')) return;
    await save({ icsUrl: url });
    if (!url) return;
    setBusy(true); setMsg('');
    try {
      const r = await api<any>('/calendar/sync', { method: 'POST', body: { force: false } });
      if (r.errors?.length) setMsg(r.errors.join(' ')); else await upcoming();
    } catch (e: any) { setMsg(e.message); }
    setBusy(false);
  };
  const linkSteps = (steps: [string, string?][], placeholder: string) => (
    <div className="setup-row" style={{ display: 'block' }}>
      <div className="setup-list">
        {steps.map(([t, url]) => <div key={t} className="setup-mrow"><span className="grow">{t}</span>{url && <button className="btn sm primary" onClick={() => { openLink(url); setWatching(true); }}>Open</button>}</div>)}
      </div>
      {watching && <div className="d row" style={{ gap: 6, marginTop: 8 }}><Loader2 size={13} className="spin" />Waiting for you to copy the link. It connects by itself.</div>}
      <input className="input" style={{ width: '100%', marginTop: 8 }} defaultValue={s.icsUrl} placeholder={placeholder}
        onPaste={(e) => { const v = e.clipboardData.getData('text').trim(); setTimeout(() => saveLink(v)); }} onBlur={(e) => saveLink(e.target.value.trim())} />
      {busy && <div className="d row" style={{ gap: 6, marginTop: 8 }}><Loader2 size={13} className="spin" />Reading your calendar...</div>}
      {msg && <div className="d" style={{ color: 'var(--red)', marginTop: 8 }}>{msg}</div>}
    </div>
  );
  const card = (k: 'mac' | 'google' | 'outlook', icon: ReactNode, t: string, d: string) => (
    <button className={`setup-choice${pick === k ? ' on' : ''}`} onClick={() => setPick(k)}>
      <div className="setup-ico">{icon}</div><div className="grow"><div className="t">{t}</div><div className="d">{d}</div></div><span className="setup-radio" />
    </button>
  );
  return (<>
    {!!count && <div className="inline-ok" style={{ padding: 0, marginBottom: 12 }}><Check size={14} />Connected: {count} meeting{count === 1 ? '' : 's'} in the next two weeks</div>}
    <div className="setup-list">
      {card('mac', <Calendar size={16} />, 'Apple Calendar on this Mac', 'iCloud, or an account already in the Calendar app.')}
      {card('google', <Cloud size={16} />, 'Google Calendar', 'Paste one link from Google. Two minutes.')}
      {card('outlook', <Users size={16} />, 'Work Outlook (Microsoft 365)', 'Paste a link from Outlook, or connect through Claude.')}
    </div>
    <div style={{ marginTop: 12 }}>
      {pick === 'mac' && <ConnectCalendar />}
      {pick === 'google' && linkSteps([
        ['1. Open Google Calendar settings and click your calendar on the left', LINKS.googleCalendar],
        ['2. Scroll to "Secret address in iCal format" and copy it'],
        ['3. Done. OpenMinutes picks it up when you copy it (or paste it below)'],
      ], 'https://calendar.google.com/calendar/ical/.../basic.ics')}
      {pick === 'outlook' && <>
        {linkSteps([
          ['1. Open the Outlook publish page and sign in with your work account', LINKS.outlookPublish],
          ['2. Under "Publish a calendar" pick Calendar and "Can view all details", then Publish'],
          ['3. Copy the ICS link. OpenMinutes picks it up by itself'],
        ], 'https://outlook.office365.com/owa/calendar/.../calendar.ics')}
        <p className="faint small" style={{ margin: '12px 0 8px' }}>No Publish option? Your company blocks it. Connect through Claude instead:</p>
        <WorkOutlook st={st} reload={reload} on={!!s.outlookViaClaude} save={async (patch) => { await save(patch); upcoming().catch(() => {}); }} />
      </>}
    </div>
    <CalendarPicker hidden={s.hiddenCalendars || []} set={save} />
  </>);
}

export const BACKUP_COPY = 'Daily backup of your tasks, pages, meetings, transcripts and summaries (not audio), so you have it in the cloud and on your next Mac. Connect Google Drive, or pick any folder (iCloud Drive, OneDrive, Dropbox).';
export type Backup = { file: string; name: string; size: number; at: string };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Restore with an inline confirm. The server exits after staging the file and the app relaunches it, so wait for it, then reload.
export function RestoreButton({ file, id, primary }: { file?: string; id?: string; primary?: boolean }) {
  const [arm, setArm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const restore = async () => {
    setBusy(true); setErr('');
    try {
      await (id ? api('/gdrive/restore', { body: { id } }) : api('/backup/restore', { body: { file } }));
      await wait(1000);
      for (let i = 0; ; i++) {
        try { await api('/status'); break; } catch { if (i > 120) throw new Error('OpenMinutes did not come back. Quit and reopen it.'); await wait(500); }
      }
      location.reload();
    } catch (e: any) { setErr(e.message); setBusy(false); setArm(false); }
  };
  return (
    <div className="row wrap" style={{ gap: 6, justifyContent: 'flex-end' }}>
      {busy ? <span className="row small muted" style={{ gap: 6 }}><Loader2 size={13} className="spin" />Restoring...</span>
        : arm ? <><span className="small muted">Replace everything in OpenMinutes with this backup?</span><button className="btn sm danger-solid" onClick={restore}>Restore</button><button className="btn sm ghost" onClick={() => setArm(false)}>Cancel</button></>
        : <button className={`btn sm${primary ? ' primary' : ''}`} onClick={() => setArm(true)}>Restore</button>}
      {err && <div className="setup-err" style={{ flexBasis: '100%', textAlign: 'right' }}>{err}</div>}
    </div>
  );
}

type Drive = { configured: boolean; connected: boolean; email: string; lastUploadAt: string; backups: { id: string; name: string; size: number; at: string }[] };

// Google Drive backups: one click opens Google sign-in in the browser; the page reloads its state when sign-in completes
export function DriveRow({ restore }: { restore?: boolean }) {
  const { data: d, reload } = useApi<Drive>('/gdrive');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  useEvent('setup', (e) => { if (e?.drive) reload(); });
  const run = async (k: string, f: () => Promise<any>) => { setBusy(k); setErr(''); try { await f(); reload(); } catch (e: any) { setErr(e.message); } setBusy(''); };
  if (!d?.configured) return null;
  const spin = (k: string) => busy === k && <Loader2 size={13} className="spin" />;
  const latest = d.backups[0];
  return (
    <div className="setup-row">
      <div className="setup-ico"><Cloud size={16} /></div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="t">{d.connected ? `Google Drive: ${d.email}` : 'Google Drive'}</div>
        <div className="d">{!d.connected ? (restore ? 'Sign in to restore from your Drive backup.' : 'Daily backup to your Google Drive. One click to sign in.')
          : restore ? (latest ? `Backup from ${fmtDate(latest.at)}, ${fmtTime(latest.at)}` : 'No OpenMinutes backups in this Drive yet.')
          : `Last upload: ${d.lastUploadAt ? `${fmtDate(d.lastUploadAt)}, ${fmtTime(d.lastUploadAt)}` : 'not yet'}`}</div>
        {err && <div className="setup-err">{err}</div>}
      </div>
      {!d.connected ? <button className="btn sm primary" disabled={!!busy} onClick={() => run('connect', () => api('/gdrive/connect', { method: 'POST' }))}>{spin('connect')}Connect</button>
        : restore ? (latest && <RestoreButton id={latest.id} primary />)
        : <div className="row" style={{ gap: 6 }}>
            <button className="btn sm ghost" disabled={!!busy} onClick={() => run('off', () => api('/gdrive/disconnect', { method: 'POST' }))}>Disconnect</button>
            <button className="btn sm" disabled={!!busy} onClick={() => run('now', () => api('/gdrive/backup', { method: 'POST' }))}>{spin('now')}Back up now</button>
          </div>}
    </div>
  );
}

export default function Setup({ onDone, canClose, onClose }: { onDone: () => void; canClose?: boolean; onClose?: () => void }) {
  useEffect(() => {
    if (!canClose) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose?.();
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [canClose]);
  const [st, setSt] = useState<Status | null>(null);
  const [s, setS] = useState<any>(null);
  const [step, setStep] = useState<Step>('welcome');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [engineLine, setEngineLine] = useState<string | null>(null);
  const [claudeLine, setClaudeLine] = useState<string | null>(null);
  const [aiLine, setAiLine] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  const [copied, setCopied] = useFlash();
  const [busy, setBusy] = useState('');
  const [found, setFound] = useState<{ dir: string; backups: Backup[] } | null>(null);
  const [agents, setAgents] = useState<{ claude?: boolean; codex?: boolean } | null>(null);

  const load = () => api<Status>('/setup').then((x) => { setSt(x); return x; }).catch((e) => { setErr(e.message); return null; });
  useEffect(() => {
    load().then((x) => x && setName(x.name));
    api('/settings').then(setS).catch((e) => setErr(e.message));
  }, []);

  useEvent('setup', (d) => {
    if (d.model) setSt((x) => x && { ...x, models: x.models.map((m) => (m.id === d.model ? { ...m, ...d } : m)) });
    if (d.engine === 'installing') setEngineLine(d.line || '');
    if (d.engine === 'done') { setEngineLine(null); load(); }
    if (d.engine === 'failed') { setEngineLine(null); setErr('The install did not finish. Check your internet connection and try again.'); }
    if (d.claude === 'installing') setClaudeLine(d.line || '');
    if (d.claude === 'done' || d.claude === 'failed') { setClaudeLine(null); load(); }
    if (d.localAI === 'installing') setAiLine(d.line || '');
    if (d.localAI === 'done' || d.localAI === 'failed') { setAiLine(''); load(); if (d.localAI === 'failed') setErr(`Local AI: ${d.line || 'install failed'}`); }
  });

  if (!st || !s) return <div className="setup">{err && <div className="setup-err">{err}</div>}</div>;

  const p = st.permissions;
  const totalSize = st.models.reduce((a, m) => a + m.size, 0);
  const gotSize = st.models.reduce((a, m) => a + (have(m) ? m.size : m.bytes && m.total ? (m.bytes / m.total) * m.size : 0), 0);
  const downloading = st.models.some((m) => !have(m) && m.bytes !== undefined && !m.error);
  const modelErr = st.models.find((m) => m.error)?.error;
  const started = st.models.some((m) => !m.present && (m.bytes !== undefined || m.done || m.error));
  const modelsOk = st.models.every(have);
  const satisfied: Partial<Record<Step, boolean>> = {
    install: st.engine && st.models.every(have),
    permissions: p.microphone === 'granted' && p.calendar === 'granted' && p.systemAudio === 'granted',
    backup: !!s.backupDir,
  };

  const save = async (patch: any) => {
    setS({ ...s, ...patch });
    try { await api('/settings', { method: 'PATCH', body: patch }); } catch (e: any) { setErr(e.message); }
  };
  const i = STEPS.indexOf(step);
  const go = (to: Step) => { setErr(''); setStep(to); };
  const next = async () => {
    if (step === 'welcome' && name.trim() && name.trim() !== s.myName) await save({ myName: name.trim() });
    go(STEPS.slice(i + 1).find((x) => !satisfied[x]) || 'done');
  };
  const finish = async () => {
    try { await api('/setup/done', { method: 'POST' }); onDone(); } catch (e: any) { setErr(e.message); }
  };
  const allow = async (kind: 'mic' | 'calendar' | 'system') => {
    setAsking(kind); setErr('');
    try { await api(`/setup/permission/${kind}`, { method: 'POST' }); await load(); } catch (e: any) { setErr(e.message); }
    setAsking(null);
  };
  const install = async () => {
    setErr(''); setEngineLine('');
    try { const r = await api('/setup/engine', { method: 'POST' }); if (r.error) { setErr(r.error); setEngineLine(null); } } catch (e: any) { setErr(e.message); setEngineLine(null); }
  };
  const run = async (k: string, f: () => Promise<any>) => { setBusy(k); setErr(''); try { await f(); } catch (e: any) { setErr(e.message); } setBusy(''); };
  const choose = (saveIt: boolean) => run('choose', async () => {
    const r = await api('/backup/choose', { body: { save: saveIt } });
    if (r.cancelled) return;
    if (saveIt) setS((x: any) => ({ ...x, backupDir: r.dir })); else setFound(r);
  });
  const installAll = async () => {
    if (!st.engine && st.brew && engineLine === null) install();
    download();
    if (!st.claude && claudeLine === null) { setClaudeLine(''); api('/setup/claude/install', { method: 'POST' }).catch((e) => setErr(e.message)); }
  };
  const download = async () => {
    setErr('');
    setSt({ ...st, models: st.models.map((m) => (have(m) ? m : { ...m, bytes: 0, error: undefined })) });
    try { await api('/setup/models', { method: 'POST' }); } catch (e: any) { setErr(e.message); }
  };

  const perm = (kind: 'mic' | 'calendar' | 'system', state: Perm, icon: ReactNode, title: string, desc: string) => (
    <div className="setup-row" key={kind}>
      <div className="setup-ico">{icon}</div>
      <div className="grow"><div className="t">{title}</div><div className="d">{state === 'denied' ? 'Turned off in System Settings. Turn on OpenMinutes there.' : desc}</div></div>
      {state === 'granted'
        ? <span className="setup-ok"><Check size={14} strokeWidth={3} /></span>
        : state === 'denied' ? <LinkBtn url={LINKS[kind]}>Open settings</LinkBtn>
        : <button className="btn sm" disabled={!!asking} onClick={() => allow(kind)}>{asking === kind ? <Loader2 size={13} className="spin" /> : null}{asking === kind ? 'Waiting' : 'Allow'}</button>}
    </div>
  );

  const body = (() => {
    switch (step) {
      case 'welcome': return (<>
        <div className="setup-hero"><Hand size={26} /></div>
        <h1>Welcome to OpenMinutes</h1>
        <p className="sub">Record your meetings, get transcripts and notes. Everything runs on this Mac.</p>
        <label className="setup-field">What should we call you?
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && next()} />
        </label>
        <p className="faint small">Used for your own lines in transcripts and for your action items.</p>
        <div style={{ marginTop: 14 }}><DriveRow restore /></div>
        {!found ? <button className="btn ghost sm" style={{ marginTop: 14, marginLeft: -8 }} disabled={!!busy} onClick={() => choose(false)}>{busy === 'choose' && <Loader2 size={13} className="spin" />}Moving from another Mac? Restore from backup</button>
          : found.backups.length ? (
            <div className="setup-row" style={{ marginTop: 16 }}>
              <div className="setup-ico"><HardDrive size={16} /></div>
              <div className="grow"><div className="t">Backup from {fmtDate(found.backups[0].at)}, {fmtTime(found.backups[0].at)}</div><div className="d ellipsis" dir="ltr">{found.dir}</div></div>
              <RestoreButton file={found.backups[0].file} primary />
            </div>
          ) : <p className="small muted" style={{ marginTop: 14 }}>No OpenMinutes backups in {found.dir}. <button className="btn ghost sm" style={{ marginLeft: -8 }} disabled={!!busy} onClick={() => choose(false)}>Choose another folder</button></p>}
      </>);
      case 'install': {
        const row = (done: boolean, label: string, size: string, work: ReactNode) => (
          <div className="setup-mrow"><span className="grow">{label}</span><span className="faint">{size}</span>{done ? <Check size={14} className="setup-green" /> : work || <span style={{ width: 14 }} />}</div>
        );
        const spin = (t?: string | null) => t !== undefined && t !== null && <span className="row small muted" style={{ gap: 6, maxWidth: 220 }}><Loader2 size={13} className="spin" /><span className="ellipsis">{t || 'Installing'}</span></span>;
        const modelsBusy = started && !modelsOk;
        return (<>
          <div className="setup-hero"><Download size={26} /></div>
          <h1>Install</h1>
          <p className="sub">Everything OpenMinutes needs, in one go. About {gb(totalSize)} plus the local AI. After that, recording and transcripts work offline.</p>
          <div className="setup-list">
            {row(st.engine, 'Speech engine', '', !st.brew ? <span className="faint small">needs Homebrew, see below</span> : spin(engineLine))}
            {row(!!modelsOk, 'Speech and voice models', gb(totalSize), modelsBusy && spin(downloading ? `${Math.floor((gotSize / totalSize) * 100)}%` : 'Paused'))}
            {row(!!st.localAI, 'Local AI, writes summaries without Claude', '5 to 18 GB', (st.localAIInstalling || aiLine) && spin(aiLine))}
            {row(st.claude, 'Claude, for best summaries and work Outlook', '', (st.claudeInstalling || claudeLine !== null) && spin(claudeLine))}
          </div>
          {modelErr && <div className="setup-err">{modelErr}</div>}
          {!st.engine && !st.brew && <>
            <p className="small">The speech engine needs Homebrew. Paste this in Terminal, then press Install again:</p>
            <div className="setup-cmd"><code>{BREW}</code><button className="btn sm" onClick={() => { navigator.clipboard.writeText(BREW); setCopied('brew'); }}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? 'Copied' : 'Copy'}</button></div>
          </>}
          {satisfied.install && st.localAI && st.claude ? <div className="inline-ok" style={{ padding: 0, marginTop: 12 }}><Check size={14} />Everything is installed</div>
            : <button className="btn primary" style={{ marginTop: 14 }} onClick={installAll}><Download size={14} />{started || engineLine !== null ? 'Install the rest' : 'Install everything'}</button>}
          {modelsBusy && <p className="faint small" style={{ marginTop: 8 }}>You can go on with setup while this downloads. Progress also shows at the bottom of the sidebar.</p>}
        </>);
      }
      case 'permissions': return (<>
        <div className="setup-hero"><Lock size={26} /></div>
        <h1>Permissions</h1>
        <p className="sub">macOS will ask you to confirm each one.</p>
        <div className="setup-list">
          {perm('mic', p.microphone, <Mic size={16} />, 'Microphone', 'To hear you in meetings.')}
          {perm('calendar', p.calendar, <Calendar size={16} />, 'Calendar', 'To name meetings and know who is in them.')}
          {perm('system', p.systemAudio, <Volume2 size={16} />, 'System audio', 'To hear the other people on the call.')}
          <AccessibilityRow />
        </div>
        <div className="setup-row" style={{ marginTop: 14 }}>
          <div className="setup-ico"><Phone size={16} /></div>
          <div className="grow"><div className="t">When a Zoom, Teams, Meet or Slack call starts</div><div className="d">OpenMinutes notices the call and can record it for you.</div></div>
          <select className="input" value={s.autoRecord} onChange={(e) => save({ autoRecord: e.target.value })}>
            <option value="ask">Ask me</option><option value="always">Record automatically</option><option value="off">Do nothing</option>
          </select>
        </div>
      </>);
      case 'calendar': return (<>
        <div className="setup-hero"><Calendar size={26} /></div>
        <h1>Calendar</h1>
        <p className="sub">See who is in each meeting and get meetings named for you.</p>
        <CalendarStep st={st} s={s} save={save} reload={load} />
      </>);
      case 'ai': {
        const opts: [string, ReactNode, string, string, boolean][] = [
          ['auto', <Sparkles size={16} />, 'Auto', st.claude ? 'Uses Claude, since it is installed.' : 'Uses Local, since Claude is not installed.', true],
          ['claude', <Cloud size={16} />, 'Claude', st.claude ? 'Best notes. Runs through your Claude login.' : 'Needs Claude Code installed.', st.claude],
          ['local', <Lock size={16} />, 'Local, private', 'Runs on this Mac, nothing leaves it.', true],
        ];
        return (<>
          <div className="setup-hero"><Sparkles size={26} /></div>
          <h1>AI for notes</h1>
          <p className="sub">Writes summaries and action items, and answers questions about your meetings.</p>
          <div className="setup-list">
            {opts.map(([v, icon, t, d, ok]) => (
              <button key={v} className={`setup-choice${s.aiProvider === v ? ' on' : ''}`} disabled={!ok} onClick={() => save({ aiProvider: v })}>
                <div className="setup-ico">{icon}</div><div className="grow"><div className="t">{t}</div><div className="d">{d}</div></div>
                <span className="setup-radio" />
              </button>
            ))}
          </div>
          {s.aiProvider !== 'claude' || !st.claude ? <LocalAIRow local={s.aiProvider === 'local'} /> : null}
          {(st.claude || st.codex) && <div className="setup-row" style={{ marginTop: 20, alignItems: 'flex-start' }}>
            <div className="setup-ico"><Terminal size={16} /></div>
            <div className="grow">
              <div className="t">Claude Code and Codex</div>
              <div className="d">Let {[st.claude && 'Claude Code', st.codex && 'Codex'].filter(Boolean).join(' and ')} read and update your meetings and tasks.</div>
              {agents && <div className="small" style={{ display: 'grid', gap: 4, marginTop: 8 }}>
                {([['claude', 'Claude Code'], ['codex', 'Codex']] as const).filter(([k]) => k in agents).map(([k, n]) => agents[k]
                  ? <span key={k} className="row setup-green" style={{ gap: 4 }}><Check size={13} strokeWidth={3} />{n} connected</span>
                  : <span key={k} className="row" style={{ gap: 4, color: 'var(--red)' }}>{n} did not connect</span>)}
              </div>}
            </div>
            {!(agents && Object.values(agents).every(Boolean)) && <button className="btn sm" disabled={!!busy} onClick={() => run('agents', async () => setAgents(await api('/setup/agents', { method: 'POST' })))}>{busy === 'agents' && <Loader2 size={13} className="spin" />}{agents ? 'Try again' : 'Connect'}</button>}
          </div>}
        </>);
      }
      case 'backup': return (<>
        <div className="setup-hero"><HardDrive size={26} /></div>
        <h1>Backup</h1>
        <p className="sub">{BACKUP_COPY}</p>
        <DriveRow />
        <div className="setup-row">
          <div className="grow"><div className="t">{s.backupDir ? 'Backing up to' : 'No backup folder yet'}</div>{s.backupDir && <div className="d ellipsis" dir="ltr">{s.backupDir}</div>}</div>
          {s.backupDir && <span className="setup-ok"><Check size={14} strokeWidth={3} /></span>}
          <button className={`btn sm${s.backupDir ? '' : ' primary'}`} disabled={!!busy} onClick={() => choose(true)}>{busy === 'choose' && <Loader2 size={13} className="spin" />}{s.backupDir ? 'Change' : 'Choose backup folder'}</button>
        </div>
      </>);
      case 'done': return (<>
        <div className="setup-hero"><PartyPopper size={26} /></div>
        <h1>You're all set{name.trim() ? `, ${name.trim()}` : ''}</h1>
        <p className="sub">When a call starts, OpenMinutes offers to record it. You can change anything later in Settings.</p>
      </>);
    }
  })();

  return (
    <div className="setup">
      <div className="setup-card" key={step} style={{ position: 'relative' }}>
        {canClose && <button className="btn ghost" aria-label="Close setup" style={{ position: 'absolute', top: 12, right: 12 }} onClick={onClose}>✕</button>}
        <div className="setup-dots">{STEPS.map((x, j) => <span key={x} className={j === i ? 'on' : j < i ? 'past' : ''} />)}</div>
        {body}
        {err && <div className="setup-err">{err}</div>}
        <div className="setup-foot">
          {i > 0 && <button className="btn ghost" onClick={() => go(STEPS[i - 1])}><ArrowLeft size={14} />Back</button>}
          <span className="spacer" />
          {step === 'done' ? <button className="btn primary" onClick={finish}>Start using OpenMinutes</button>
            : <button className={`btn ${satisfied[step] || !(step in satisfied) ? 'primary' : ''}`} onClick={next}>{satisfied[step] === false ? 'Skip for now' : step === 'welcome' ? 'Get started' : 'Next'}</button>}
        </div>
      </div>
    </div>
  );
}
