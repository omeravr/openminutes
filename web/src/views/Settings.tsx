import { useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { api, useApi, useEvent, useFlash, navigate, fmtDate, fmtTime } from '../api';
import { toast } from '../App';
import { ConnectCalendar, AccessibilityRow, RestoreButton, DriveRow, BACKUP_COPY, WorkOutlookSettings, LocalAIRow, LinkBtn, LINKS, type Backup } from './Setup';

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 2880 ? 'yesterday' : `${Math.round(m / 1440)} days ago`;
};

export function CalendarPicker({ hidden, set }: { hidden: string[]; set: (patch: any) => Promise<void> }) {
  const { data: cals } = useApi<string[]>('/calendars');
  if (!cals?.length) return null;
  return (
    <div className="setting">
      <div><div>Calendars</div><div className="d">Untick calendars OpenMinutes should ignore.</div></div>
      <div>{cals.map((c) => (
        <label key={c} className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={!hidden.includes(c)} onChange={(e) => set({ hiddenCalendars: e.target.checked ? hidden.filter((x) => x !== c) : [...hidden, c] })} />{c.replace('/', ' · ')}
        </label>
      ))}</div>
    </div>
  );
}

function BackupSection({ dir, set }: { dir: string; set: (patch: any) => Promise<void> }) {
  const { data: b, reload } = useApi<{ dir: string; lastBackupAt?: string; backups: Backup[] }>('/backup');
  const [busy, setBusy] = useState('');
  const run = async (k: string, f: () => Promise<any>) => { setBusy(k); try { await f(); reload(); } catch (e: any) { toast(e.message); } setBusy(''); };
  const choose = () => run('choose', async () => { const r = await api('/backup/choose', { body: { save: true } }); if (!r.cancelled) await set({ backupDir: r.dir }); });
  const spin = (k: string) => busy === k && <Loader2 size={13} className="spin" />;
  return (<>
    <DriveRow />
    <div className="setting">
      <div style={{ minWidth: 0 }}><div>Backup folder</div><div className="d">{BACKUP_COPY}</div></div>
      <button className="btn" disabled={!!busy} onClick={choose}>{spin('choose')}Choose folder...</button>
    </div>
    {dir && <div className="setting">
      <div style={{ minWidth: 0 }}><div className="ellipsis" dir="ltr">{dir}</div><div className="d">Last backup: {b?.lastBackupAt ? ago(b.lastBackupAt) : 'not yet'}</div></div>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn ghost sm" disabled={!!busy} onClick={() => set({ backupDir: '' }).then(reload)}>Stop backups</button>
        <button className="btn" disabled={!!busy} onClick={() => run('now', () => api('/backup/now', { method: 'POST' }))}>{spin('now')}Back up now</button>
      </div>
    </div>}
    {!!b?.backups.length && <>
      <div className="peek-h" style={{ marginTop: 14 }}>Available backups</div>
      {b.backups.map((x) => (
        <div key={x.file} className="setting">
          <div><div>{fmtDate(x.at)}, {fmtTime(x.at)}</div><div className="d">{(x.size / 1e6).toFixed(1)} MB</div></div>
          <RestoreButton file={x.file} />
        </div>
      ))}
    </>}
  </>);
}

type Update = { version: string; latest?: string; available: boolean; notes?: string; url?: string };
export async function installUpdate() {
  try { await api('/update/install', { method: 'POST' }); toast('Updating. OpenMinutes will reopen in a moment.'); } catch (e: any) { toast(e.message); }
}

function UpdateSection() {
  const { data: u, error, reload } = useApi<Update>('/update');
  const [busy, setBusy] = useState('');
  const [step, setStep] = useState('');
  useEvent('update', (d) => setStep(d.text));
  const check = async () => { setBusy('check'); try { await api('/update?force'); reload(); } catch (e: any) { toast(e.message); } setBusy(''); };
  const dev = u?.version === 'dev';
  return (
    <div className="setting">
      <div style={{ minWidth: 0 }}>
        <div>Version {u?.version ?? ''}</div>
        <div className="d">{dev ? 'Development build: updates come from git.' : error ? error : u?.available ? `Version ${u.latest} is available.` : 'You have the latest version.'}</div>
      </div>
      {!dev && (u?.available
        ? <button className="btn primary" disabled={!!busy} onClick={() => { setBusy('install'); installUpdate(); }}>{busy === 'install' && <Loader2 size={13} className="spin" />}{busy === 'install' && step ? step : 'Update and restart'}</button>
        : <button className="btn" disabled={!!busy} onClick={check}>{busy === 'check' && <Loader2 size={13} className="spin" />}Check for updates</button>)}
    </div>
  );
}

function ExportSection() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ dir: string; files: number } | null>(null);
  const run = async () => {
    setBusy(true);
    try { const r = await api('/export/markdown', { body: {} }); if (!r.cancelled) setDone(r); } catch (e: any) { toast(e.message); }
    setBusy(false);
  };
  return (
    <div className="setting">
      <div style={{ minWidth: 0 }}>
        <div>Export to Markdown folder</div>
        <div className="d">Writes pages, journal, meetings (summary, action items, transcript) and people as .md files with [[wikilinks]] into an OpenMinutes folder you can open as an Obsidian vault. One way: each export replaces the .md files it wrote before.</div>
        {done && <div className="d inline-ok" style={{ padding: '4px 0 0' }} dir="ltr"><Check size={13} />Exported {done.files} files to {done.dir}</div>}
      </div>
      <button className="btn" disabled={busy} onClick={run}>{busy && <Loader2 size={13} className="spin" />}Export...</button>
    </div>
  );
}

const LANGS: [string, string][] = [['he', 'Hebrew'], ['en', 'English'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['ar', 'Arabic'], ['fr', 'French'], ['es', 'Spanish'], ['de', 'German']];

export default function Settings() {
  const { data: s, setData } = useApi<any>('/settings');
  const [saved, setSaved] = useFlash();
  if (!s) return null;
  const set = async (patch: any) => { setData({ ...s, ...patch }); try { await api('/settings', { method: 'PATCH', body: patch }); setSaved('y'); } catch (e: any) { toast(e.message); } };
  const Row = ({ title, desc, children }: any) => <div className="setting"><div><div>{title}</div>{desc && <div className="d">{desc}</div>}</div><div>{children}</div></div>;
  return (
    <>
      <div className="topbar"><div className="crumbs">⚙️ Settings</div>{saved && <span className="inline-ok"><Check size={14} />Saved</span>}</div>
      <div className="page">
        <div className="row"><h1 className="h">Settings</h1><span className="spacer" /><button className="btn" onClick={() => navigate('#/setup')}>Run setup again</button></div>
        <h2 className="h">You</h2>
        <Row title="Your name" desc="Used for your own lines in transcripts and when assigning action items."><input className="input" defaultValue={s.myName} onBlur={(e) => set({ myName: e.target.value })} /></Row>

        <h2 className="h">Transcription</h2>
        <Row title="Languages spoken in your meetings" desc="Detection only chooses between these, which prevents made-up languages on short phrases.">
          <div className="row wrap" style={{ maxWidth: 360, justifyContent: 'flex-end' }}>
            {LANGS.map(([c, n]) => (
              <label key={c} className={`pill ${s.languages.includes(c) ? 'blue' : 'gray'}`} style={{ cursor: 'pointer' }}>
                <input type="checkbox" hidden checked={s.languages.includes(c)} onChange={(e) => set({ languages: e.target.checked ? [...s.languages, c] : s.languages.filter((x: string) => x !== c) })} />{n}
              </label>
            ))}
          </div>
        </Row>
        <Row title="Hebrew-tuned model" desc="Route Hebrew speech to ivrit.ai's Whisper fine-tune (much better Hebrew). English stays on Whisper large-v3-turbo.">
          <input type="checkbox" checked={s.hebrewModel} onChange={(e) => set({ hebrewModel: e.target.checked })} />
        </Row>
        <Row title="Hebrew speed" desc="Accurate uses ivrit.ai large-v3 (best with tech terms, ~7 min per hour of audio). Fast uses the turbo fine-tune (~3x faster).">
          <select className="input" value={s.hebrewFast ? 'fast' : 'accurate'} onChange={(e) => set({ hebrewFast: e.target.value === 'fast' })}>
            <option value="accurate">Accurate</option><option value="fast">Fast</option>
          </select>
        </Row>

        <h2 className="h">Recording</h2>
        <Row title="When a call starts" desc="Detected from the app using your mic: Zoom, Teams, Slack, FaceTime, Webex or a browser.">
          <select className="input" value={s.autoRecord} onChange={(e) => set({ autoRecord: e.target.value })}>
            <option value="ask">Ask me</option><option value="always">Record automatically</option><option value="off">Do nothing</option>
          </select>
        </Row>
        <Row title="Stop when the call ends" desc="Stops 30 seconds after the call app releases the mic, then transcribes.">
          <input type="checkbox" checked={s.autoStop} onChange={(e) => set({ autoStop: e.target.checked })} />
        </Row>

        <h2 className="h">AI</h2>
        <Row title="Words to get right" desc="Product, customer and people names, comma separated. Helps the transcript and summary spell them right (e.g. Acme, Kubernetes, Dana Levi).">
          <input className="input" style={{ width: 340 }} defaultValue={s.vocabulary} placeholder="Acme, Kubernetes, Dana Levi" onBlur={(e) => set({ vocabulary: e.target.value.trim() })} />
        </Row>
        <Row title="Summary language"><select className="input" value={s.summaryLanguage} onChange={(e) => set({ summaryLanguage: e.target.value })}>
          <option value="en">English</option><option value="he">Hebrew</option><option value="auto">Same as the meeting</option></select></Row>
        <Row title="AI for summaries and Ask" desc="Local runs on this Mac via Ollama, nothing leaves it. Auto uses Claude when installed, otherwise local.">
          <select className="input" value={s.aiProvider} onChange={(e) => set({ aiProvider: e.target.value })}><option value="auto">Auto</option><option value="claude">Claude (cloud)</option><option value="local">Local (private)</option></select>
        </Row>
        {s.aiProvider !== 'claude' && <LocalAIRow local={s.aiProvider === 'local'} />}
        {s.aiProvider !== 'claude' && <Row title="Local model" desc="Any Ollama model. Downloaded automatically on first use.">
          <input className="input" style={{ width: 340 }} defaultValue={s.localModel} onBlur={(e) => set({ localModel: e.target.value.trim() })} />
        </Row>}
        {s.aiProvider !== 'local' && <Row title="Claude model" desc="Runs through your local Claude Code login. No API key needed.">
          <select className="input" value={s.aiModel} onChange={(e) => set({ aiModel: e.target.value })}><option value="haiku">Haiku (fast)</option><option value="sonnet">Sonnet (balanced)</option><option value="opus">Opus (best)</option></select>
        </Row>}

        <h2 className="h">Updates</h2>
        <UpdateSection />

        <h2 className="h">Backup</h2>
        <BackupSection dir={s.backupDir || ''} set={set} />

        <h2 className="h">Markdown export</h2>
        <ExportSection />

        <h2 className="h">Integrations</h2>
        <div style={{ margin: '8px 0 4px' }}><ConnectCalendar /></div>
        <CalendarPicker hidden={s.hiddenCalendars || []} set={set} />
        <div style={{ margin: '8px 0 4px' }}><AccessibilityRow /></div>
        <div className="peek-h" style={{ marginTop: 14 }}>Other ways to connect a calendar</div>
        <div style={{ margin: '8px 0 4px' }}><WorkOutlookSettings on={!!s.outlookViaClaude} save={set} /></div>
        <Row title="Calendar link (ICS)" desc="Google Calendar: Settings &gt; your calendar &gt; Secret address in iCal format. Outlook web: Settings &gt; Calendar &gt; Shared calendars &gt; Publish &gt; ICS link.">
          <div style={{ display: 'grid', gap: 6, justifyItems: 'end' }}>
            <input className="input" style={{ width: 340 }} defaultValue={s.icsUrl} placeholder="https://calendar.google.com/calendar/ical/.../basic.ics" onBlur={(e) => set({ icsUrl: e.target.value.trim() })} />
            <div className="row" style={{ gap: 4 }}><LinkBtn url={LINKS.googleCalendar}>Google Calendar settings</LinkBtn><LinkBtn url={LINKS.outlookPublish}>Outlook publish page</LinkBtn></div>
          </div>
        </Row>
        <Row title="Jira base URL" desc="Ticket keys on tasks link here.">
          <input className="input" style={{ width: 340 }} defaultValue={s.jiraUrl} placeholder="https://your-org.atlassian.net" onBlur={(e) => set({ jiraUrl: e.target.value.trim().replace(/\/$/, '') })} />
        </Row>
        <Row title="Agents (MCP)" desc="Let Claude Code, Codex or Cursor read and update your tasks, meetings and pages.">
          <code className="small" style={{ background: 'var(--bg-gray)', padding: '4px 8px', borderRadius: 4, userSelect: 'all' }}>claude mcp add -s user openminutes -- /Applications/OpenMinutes.app/Contents/Resources/bin/node /Applications/OpenMinutes.app/Contents/Resources/app/server/bin/openminutes-mcp.js</code>
        </Row>
      </div>
    </>
  );
}
