import { useEffect, useState } from 'react';
import { Home, Mic, CheckSquare, Calendar, Search, Settings, Sparkles, Plus, ChevronRight, ChevronDown, FileText, Trash2, Square, Pause, Play, AudioLines, ListChecks, Loader2, ArrowRight, BookOpen, Users, Waypoints, Download } from 'lucide-react';
import { api, navigate, useApi, useEvent, useStored, useFlash, ageGroup, fmtTime } from '../api';
import { meetingMenu } from './MeetingMenu';
import { toast } from '../App';
import { installUpdate } from '../views/Settings';

// clickable div that keyboard and screen readers can use too
export const press = (f: () => void) => ({ role: 'button', tabIndex: 0, onClick: f, onKeyDown: (e: any) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); f(); } } });

type PageRow = { id: string; parent_id: string | null; title: string; icon: string };

export async function newPage(parent_id: string | null = null) {
  const { id } = await api('/pages', { body: { title: '', parent_id } });
  navigate(`#/page/${id}`);
}

// Ticking mm:ss since a start time; freezes while paused.
export function Elapsed({ since, paused = false, pausedMs = 0, pausedAt }: { since: string; paused?: boolean; pausedMs?: number; pausedAt?: string | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (paused) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [paused, since]);
  const end = paused && pausedAt ? Date.parse(pausedAt) : now;  // recorded time excludes pauses
  const s = Math.max(0, Math.floor((end - Date.parse(since) - pausedMs) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
  return <span className="elapsed">{h ? `${h}:${String(m).padStart(2, '0')}` : m}:{ss}</span>;
}

export const pauseRec = () => api('/record/pause', { method: 'POST' }).catch((e) => toast(e.message));
export const stopRec = () => api('/record/stop', { method: 'POST' }).catch((e) => toast(e.message));

export function RecordControl({ compact = false }: { compact?: boolean }) {
  const [rec, setRec] = useState<any>(null);
  useEvent('status', (s) => setRec(s.recording));
  if (rec && !compact) return null;  // the compact slot at the top shows the live banner
  if (rec) return (
    <div className={`rec-banner ${rec.paused ? 'paused' : ''}`}>
      {rec.paused ? <Pause size={12} fill="currentColor" /> : <span className="pulse" />}
      <span className="t" onClick={() => navigate(`#/meeting/${rec.meetingId}`)} title={rec.title}>
        <Elapsed since={rec.startedAt} paused={rec.paused} pausedMs={rec.pausedMs} pausedAt={rec.pausedAt} /> {rec.paused ? 'Paused' : rec.title}
      </span>
      <button className="icon-btn" title={rec.paused ? 'Resume recording' : 'Pause recording'} onClick={pauseRec}>{rec.paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}</button>
      <button className="icon-btn" title="Stop and transcribe" onClick={stopRec}><Square size={13} fill="currentColor" /></button>
    </div>
  );
  return compact ? null : (
    <div className="nav" {...press(() => api('/record/start', { method: 'POST' }).catch((e) => toast(e.message)))}>
      <span style={{ width: 17, display: 'grid', placeItems: 'center' }}><span className="dot" style={{ background: 'var(--red)' }} /></span>Record meeting
    </div>
  );
}

// is page id inside (or equal to) root? Deleting a page archives its subpages too.
const within = (pages: PageRow[], id: string | null, root: string): boolean => !!id && (id === root || within(pages, pages.find((x) => x.id === id)?.parent_id ?? null, root));

function Tree({ pages, parent, depth, current }: { pages: PageRow[]; parent: string | null; depth: number; current?: string }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [armed, arm] = useFlash(3000);
  const kids = pages.filter((p) => (p.parent_id || null) === parent);
  return (
    <>
      {kids.map((p) => {
        const hasKids = pages.some((x) => x.parent_id === p.id);
        return (
          <div key={p.id}>
            <div className={`tree-item ${current === p.id ? 'active' : ''} ${armed === p.id ? 'armed' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => navigate(`#/page/${p.id}`)}>
              <button className="icon-btn" aria-label={hasKids ? (open[p.id] ? 'Collapse' : 'Expand') : undefined} onClick={(e) => { e.stopPropagation(); setOpen((o) => ({ ...o, [p.id]: !o[p.id] })); }} style={{ visibility: hasKids ? 'visible' : 'hidden' }}>
                {open[p.id] ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              <span style={{ width: 18, textAlign: 'center' }}>{p.icon || <FileText size={15} color="#91918e" />}</span>
              <span className="t" dir="auto" {...press(() => navigate(`#/page/${p.id}`))}>{p.title || 'Untitled'}</span>
              <span className="acts">
                {armed === p.id
                  ? <button className="icon-btn confirm" title="Click again to delete" onClick={(e) => { e.stopPropagation(); arm(null); if (current && within(pages, current, p.id)) navigate('#/home', true); api(`/pages/${p.id}`, { method: 'DELETE' }).catch((er) => toast(er.message)); }}>Delete?</button>
                  : <button className="icon-btn" title="Delete" onClick={(e) => { e.stopPropagation(); arm(p.id); }}><Trash2 size={13} /></button>}
                <button className="icon-btn" title="Add a page inside" onClick={(e) => { e.stopPropagation(); setOpen((o) => ({ ...o, [p.id]: true })); newPage(p.id); }}><Plus size={13} /></button>
              </span>
            </div>
            {open[p.id] && <Tree pages={pages} parent={p.id} depth={depth + 1} current={current} />}
          </div>
        );
      })}
    </>
  );
}

const KIDS = [
  { tab: 'summary', label: 'Summary', icon: <Sparkles size={14} /> },
  { tab: 'actions', label: 'Action items', icon: <ListChecks size={14} /> },
  { tab: 'transcript', label: 'Transcript', icon: <AudioLines size={14} /> },
  { tab: 'notes', label: 'My notes', icon: <FileText size={14} /> },
];

function MeetingKids({ id, tab, current }: { id: string; tab?: string; current: boolean }) {
  const { data: m } = useApi<any>(`/meetings/${id}`, ['meeting']);  // only fetched while the row is expanded
  const n = m?.summary?.action_items?.length;
  const on = tab || (m?.status === 'recording' ? 'transcript' : 'summary');  // same default as the Meeting view
  return (
    <>
      {KIDS.map((k) => (
        <div key={k.tab} className={`tree-item kid ${current && on === k.tab ? 'active' : ''}`} {...press(() => navigate(`#/meeting/${id}?tab=${k.tab}`))}>
          {k.icon}<span className="t">{k.label}</span>{k.tab === 'actions' && !!n && <span className="count">{n}</span>}
        </div>
      ))}
    </>
  );
}

function MeetingRow({ m, current, tab, rec }: { m: any; current?: string; tab?: string; rec?: any }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? current === m.id;  // the meeting you are on opens by itself
  return (
    <>
      <div className={`tree-item ${current === m.id ? 'cur' : ''} ${rec ? 'live' : ''}`} onClick={() => navigate(`#/meeting/${m.id}`)} onContextMenu={meetingMenu(m.id, m.title)} title={m.title}>
        <button className="icon-btn" aria-label={isOpen ? 'Collapse' : 'Expand'} onClick={(e) => { e.stopPropagation(); setOpen(!isOpen); }}>
          {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {rec ? <span className="pulse" style={{ width: 8, height: 8, margin: '0 4px' }} /> : m.status === 'processing' ? <Loader2 size={14} className="spin" color="var(--accent)" /> : <Mic size={14} color="var(--icon)" />}
        <span className="t" dir="auto">{m.title}</span>
        <span className="when">{rec ? <Elapsed since={rec.startedAt} paused={rec.paused} pausedMs={rec.pausedMs} pausedAt={rec.pausedAt} /> : ['Today', 'Yesterday'].includes(ageGroup(m.started_at)) ? fmtTime(m.started_at) : new Date(m.started_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
      </div>
      {isOpen && <div className="kids"><MeetingKids id={m.id} tab={tab} current={current === m.id} /></div>}
    </>
  );
}

function Section({ id, label, children, actions }: { id: string; label: string; children: any; actions?: any }) {
  const [open, setOpen] = useStored(`om.side.${id}`, true);
  return (
    <>
      <div className="side-section" onClick={() => setOpen(!open)} role="button" aria-expanded={open}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<span className="grow">{label}</span>
        <span className="acts" onClick={(e) => e.stopPropagation()}>{actions}</span>
      </div>
      {open && children}
    </>
  );
}

export default function Sidebar({ view, id, tab, onSearch, onAsk }: { view: string; id?: string; tab?: string; onSearch: () => void; onAsk: () => void }) {
  const { data: pages } = useApi<PageRow[]>('/pages', ['pages']);
  const { data: tasks } = useApi<any[]>('/tasks', ['tasks']);
  const { data: meetings } = useApi<any[]>('/meetings', ['meeting']);
  const { data: status } = useApi<any>('/status', ['status']);
  const rec = status?.recording;
  const open = tasks?.filter((t) => t.status !== 'done').length;
  const recent = (meetings || []).filter((m) => m.id !== rec?.meetingId).slice(0, 15);
  const groups: Record<string, any[]> = {};
  for (const m of recent) (groups[ageGroup(m.started_at)] ||= []).push(m);
  const recM = rec && ((meetings || []).find((m) => m.id === rec.meetingId) || { id: rec.meetingId, title: rec.title });
  const current = view === 'meeting' ? id : undefined;
  const Nav = ({ to, icon, label, extra }: any) => (
    <div className={`nav ${view === to || (to === 'people' && view === 'person') ? 'active' : ''}`} {...press(() => navigate(`#/${to}`))}>{icon}{label}{extra}</div>
  );
  return (
    <aside className="sidebar">
      <div className="ws"><div className="ws-logo">O</div>OpenMinutes</div>
      <RecordControl compact />
      <div className="nav" {...press(onSearch)}><Search size={17} />Search<span className="count kbd">⌘K</span></div>
      <div className="nav" {...press(onAsk)}><Sparkles size={17} />Ask AI<span className="count kbd">⌘J</span></div>
      <Nav to="home" icon={<Home size={17} />} label="Home" />
      <Nav to="calendar" icon={<Calendar size={17} />} label="Calendar" />
      <Nav to="tasks" icon={<CheckSquare size={17} />} label="Tasks" extra={open ? <span className="count">{open}</span> : null} />
      <Nav to="journal" icon={<BookOpen size={17} />} label="Journal" extra={<span className="count kbd">⌘⇧N</span>} />
      <Nav to="people" icon={<Users size={17} />} label="People" />
      <Nav to="graph" icon={<Waypoints size={17} />} label="Graph" />
      <RecordControl />

      <Section id="meetings" label="Meetings" actions={<button className="icon-btn" title="All meetings" {...press(() => navigate('#/meetings'))}><ArrowRight size={14} /></button>}>
        {recM && <MeetingRow m={recM} current={current} tab={tab} rec={rec} />}
        {Object.entries(groups).map(([g, ms]) => (
          <div key={g}>
            <div className="side-group">{g}</div>
            {ms.map((m) => <MeetingRow key={m.id} m={m} current={current} tab={tab} />)}
          </div>
        ))}
        {meetings && !meetings.length && !rec && <div className="side-empty">No meetings yet. Recordings show up here.</div>}
        <div className={`add-row ${view === 'meetings' ? 'active' : ''}`} onClick={() => navigate('#/meetings')}><Mic size={14} /> All meetings{meetings && meetings.length > 15 && <span className="count">{meetings.length}</span>}</div>
      </Section>

      <Section id="pages" label="Pages" actions={<button className="icon-btn" title="New page" onClick={() => newPage()}><Plus size={14} /></button>}>
        {pages && <Tree pages={pages} parent={null} depth={0} current={view === 'page' ? id : undefined} />}
        <div className="add-row" {...press(() => newPage())}><Plus size={14} /> New page</div>
      </Section>
      <div className="spacer" />
      <ActivityRow />
      <UpdateRow />
      <Nav to="settings" icon={<Settings size={17} />} label="Settings" />
    </aside>
  );
}

// shows only when a newer release exists (checked every 6 h by the server)
// whatever runs in the background (Outlook sync, Drive backup, transcription, update), so nothing looks stuck
function ActivityRow() {
  const { data, setData } = useApi<{ id: string; label: string; detail: string }[]>('/jobs');
  useEvent('jobs', setData);
  if (!data?.length) return null;
  return <>{data.map((j) => (
    <div key={j.id} className="add-row" style={{ cursor: 'default' }} title={j.label}>
      <Loader2 size={14} className="spin" /><span className="ellipsis">{j.label}</span>{j.detail && <span className="count">{j.detail}</span>}
    </div>
  ))}</>;
}

function UpdateRow() {
  const { data: u } = useApi<{ available: boolean; latest?: string }>('/update');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState('Updating...');
  useEvent('update', (d) => setStep(d.text));
  if (!u?.available) return null;
  if (busy) return <div className="add-row" style={{ color: 'var(--accent)' }}><Loader2 size={14} className="spin" /> {step}</div>;
  return <div className="add-row" style={{ color: 'var(--accent)' }} title="Download and restart" {...press(() => { setBusy(true); installUpdate().finally(() => setBusy(false)); })}><Download size={14} /> Update to {u.latest}</div>;
}
