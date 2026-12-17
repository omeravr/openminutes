import { useState } from 'react';
import { Sparkles, BookOpen, ArrowRight, ChevronRight, MapPin, Users, Video, Circle, FileText, AudioLines, Loader2 } from 'lucide-react';
import { api, navigate, useApi, useEscape, todayIso, fmtTime, fmtDur, dayLabel, byOwner } from '../api';
import { SetupHelp } from './Calendar';
import { Due, Owner } from './Tasks';
import { StatusPill } from './Meetings';
import LiveBox from '../components/LiveBox';
import { toast } from '../App';

type Item = { key: string; start: string; end?: string; title: string; event?: any; meeting?: any };

const startRec = () => api('/record/start', { method: 'POST' }).catch((e) => toast(e.message));
const placeOf = (e: any) => ((e.attendees.find((a: any) => a.room)?.name || e.location || '') as string)
  .replace(/https?:\/\/\S+/g, '').split(/;\s*/).map((x) => x.trim().replace(/ - Meeting Room$/, '')).filter(Boolean).join(', ');

// Calendar events and recordings in one time-ordered list; a recording made during an event is folded into it
function timeline(events: any[], meetings: any[], day: string): Item[] {
  const linked = new Set(events.map((e) => e.meeting?.id).filter(Boolean));
  const items: Item[] = events.filter((e) => !e.all_day && dayLabel(e.start) === day)
    .map((e) => ({ key: e.id, start: e.start, end: e.end, title: e.title, event: e, meeting: e.meeting && (meetings.find((m) => m.id === e.meeting.id) || e.meeting) }));
  for (const m of meetings) if (!linked.has(m.id) && dayLabel(m.started_at) === day) items.push({ key: m.id, start: m.started_at, end: m.ended_at, title: m.title, meeting: m });
  return items.sort((a, b) => a.start.localeCompare(b.start));
}

function Peek({ it }: { it: Item }) {
  const { data: settings } = useApi<any>('/settings');
  const { data: m } = useApi<any>(it.meeting ? `/meetings/${it.meeting.id}` : null, ['meeting']);
  const e = it.event, s = m?.summary;
  const people = (m?.attendees || e?.attendees || []).filter((a: any) => !a.room);
  const open = (tab: string) => navigate(`#/meeting/${it.meeting.id}?tab=${tab}`);
  return (
    <div className="peek">
      {!!people.length && <div className="small muted" dir="auto"><Users size={12} /> {people.slice(0, 8).map((a: any) => a.name || a.email).join(', ')}{people.length > 8 && ` +${people.length - 8}`}</div>}
      {!it.meeting && <>
        {e?.notes && <div className="small muted clamp2" dir="auto">{e.notes}</div>}
        <div className="faint small">Not recorded. {Date.parse(it.end || it.start) > Date.now() ? 'Press Record when it starts, or OpenMinutes asks you when the call uses your mic.' : ''}</div>
      </>}
      {it.meeting && !m && <div className="faint small"><Loader2 size={12} className="spin" /> Loading...</div>}
      {m?.status === 'recording' && <div className="small"><span className="pulse" style={{ width: 7, height: 7 }} /> Recording now. The summary is written when you stop.</div>}
      {m?.status === 'processing' && <div className="small muted">{m.progress?.label || 'Processing'} {Math.round((m.progress?.p || 0) * 100)}%. The summary appears here when it is done.</div>}
      {s?.summary && <p className="lead clamp4" dir="auto">{s.summary}</p>}
      {!!s?.action_items?.length && (
        <div>
          <div className="peek-h">Action items <span className="faint">{s.action_items.length}</span></div>
          {byOwner<any>(s.action_items, settings?.myName).flatMap(([o, v]) => v.map((a, i) => ({ a, o: i ? '' : o }))).slice(0, 5).map(({ a, o }, i) => (
            <div key={i}>
              {o && <div className="ai-owner" dir="auto">{o}</div>}
              <div className="peek-ai"><span className="box" /><span dir="auto">{a.task}{a.owner && <span className="pill gray">{a.owner}</span>}{a.due && <span className="pill orange">{a.due}</span>}</span></div>
            </div>
          ))}
          {s.action_items.length > 5 && <div className="faint small" style={{ paddingLeft: 22 }}>+{s.action_items.length - 5} more</div>}
        </div>
      )}
      {m?.status === 'ready' && !s?.summary && <div className="faint small">No summary for this one.</div>}
      {it.meeting && (
        <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
          <button className="btn sm" onClick={() => open('summary')}><Sparkles size={13} />Summary</button>
          <button className="btn sm" onClick={() => open('transcript')}><AudioLines size={13} />Transcript</button>
          <button className="btn sm" onClick={() => open('notes')}><FileText size={13} />My notes</button>
        </div>
      )}
    </div>
  );
}

function Row({ it, open, onToggle }: { it: Item; open: boolean; onToggle: () => void }) {
  const now = Date.now(), s = Date.parse(it.start), en = it.end ? Date.parse(it.end) : s;
  const live = it.meeting?.status === 'recording';
  const past = en < now && !live, isNow = (s <= now && en >= now) || live;
  const e = it.event;
  const place = e ? placeOf(e) : '';
  const people = (e?.attendees || it.meeting?.attendees || []).filter((a: any) => !a.room);
  const stop = (f: () => void) => (ev: any) => { ev.stopPropagation(); f(); };
  return (
    <div className={`tl ${past ? 'past' : ''} ${isNow ? 'now' : ''} ${open ? 'open' : ''}`}>
      <div className="tl-row" role="button" tabIndex={0} aria-expanded={open} onClick={onToggle} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onToggle(); } }}>
        <div className="time-col">{fmtTime(it.start)}<div className="faint small">{it.end ? fmtDur(it.start, it.end) : ''}</div></div>
        <div className="bar" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="tl-title" dir="auto">{it.title}</span>
            {it.meeting ? (StatusPill({ m: it.meeting }) || <span className="pill green">Recorded</span>) : null}
          </div>
          <div className="row wrap small muted" style={{ marginTop: 2, gap: 10 }}>
            {place && <span className="row" style={{ gap: 3, minWidth: 0 }}><MapPin size={12} style={{ flexShrink: 0 }} /><span className="ellipsis">{place}</span></span>}
            {!!people.length && <span className="row" style={{ gap: 3 }}><Users size={12} />{people.length}</span>}
            {!e && <span>Recorded without a calendar event</span>}
            {!open && it.meeting?.gist && <span className="ellipsis" dir="auto" style={{ flex: 1, minWidth: 0 }}>{it.meeting.gist}</span>}
          </div>
        </div>
        <div className="row tl-acts">
          {e?.join_url && en > now && <a className="btn sm primary" href={e.join_url} target="_blank" onClick={(ev) => ev.stopPropagation()}><Video size={13} />Join</a>}
          {!it.meeting && s - now < 15 * 60e3 && en > now && <button className="btn sm" title="Start recording now" onClick={stop(startRec)}><Circle size={9} fill="var(--red)" color="var(--red)" />Record</button>}
          {it.meeting && <button className="btn sm" onClick={stop(() => navigate(`#/meeting/${it.meeting.id}`))}>Open</button>}
          <ChevronRight size={15} className="chev" />
        </div>
      </div>
      {open && <Peek it={it} />}
    </div>
  );
}

function Timeline({ items, nowLine }: { items: Item[]; nowLine?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  useEscape(() => setOpen(null), !!open);
  const nowAt = nowLine ? items.findIndex((it) => Date.parse(it.start) > Date.now()) : -2;
  return (
    <div>
      {items.map((it, i) => (
        <div key={it.key}>
          {i === nowAt && <div className="now-line"><span>{fmtTime(new Date().toISOString())}</span></div>}
          <Row it={it} open={open === it.key} onToggle={() => setOpen(open === it.key ? null : it.key)} />
        </div>
      ))}
      {nowLine && nowAt === -1 && !!items.length && <div className="now-line"><span>{fmtTime(new Date().toISOString())}</span></div>}
    </div>
  );
}

export default function Home({ onAsk }: { onAsk: () => void }) {
  const [range] = useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return `/calendar?from=${d.toISOString()}&to=${new Date(d.getTime() + 2 * 86400e3).toISOString()}`; });
  const { data: events } = useApi<any[]>(range);
  const { data: tasks } = useApi<any[]>('/tasks', ['tasks']);
  const { data: meetings } = useApi<any[]>('/meetings', ['meeting']);
  const { data: settings } = useApi<any>('/settings');
  const { data: rec } = useApi<any>('/status', ['status']);
  const h = new Date().getHours();
  const greet = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const open = (tasks || []).filter((t) => t.status !== 'done');
  const focus = open.filter((t) => (t.due && t.due <= todayIso(2)) || t.priority === 'urgent' || t.status === 'doing')
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999')).slice(0, 10);
  const today = timeline(events || [], meetings || [], 'Today');
  const tomorrow = timeline(events || [], [], 'Tomorrow').slice(0, 4);
  const allDay = (events || []).filter((e) => e.all_day && dayLabel(e.start) === 'Today');
  const left = today.filter((it) => it.event && Date.parse(it.start) > Date.now()).length;
  const recorded = today.filter((it) => it.meeting).length;

  return (
    <>
      <div className="topbar"><div className="crumbs">Home</div><button className="btn ghost sm" onClick={() => navigate('#/journal')}><BookOpen size={14} />Today's journal</button></div>
      <div className="page wide" style={{ maxWidth: 1100 }}>
        {rec?.recording && <LiveBox key={rec.recording.meetingId} meetingId={rec.recording.meetingId} paused={!!rec.recording.paused} link />}
        <h1 className="h" style={{ marginTop: 24 }}>{greet}{settings?.myName ? `, ${settings.myName}` : ''}</h1>
        <div className="sub">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · {left} meeting{left === 1 ? '' : 's'} left today · {recorded} recorded · {open.length} open task{open.length === 1 ? '' : 's'}</div>

        <div className="card pad row ask" style={{ marginTop: 22, cursor: 'text' }} onClick={onAsk}>
          <Sparkles size={16} color="var(--icon)" /><span className="faint">Ask about your meetings and tasks...</span><span className="spacer" /><span className="kbd">⌘J</span>
        </div>

        <div className="grid2" style={{ marginTop: 8 }}>
          <div>
            <h2 className="h">Today <span className="spacer" /><button className="btn ghost sm" onClick={() => navigate('#/calendar')}>Calendar <ArrowRight size={13} /></button></h2>
            {!!allDay.length && <div className="row wrap" style={{ gap: 4, margin: '0 0 6px 10px' }}>{allDay.map((e) => <span key={e.id} className="pill gray" dir="auto">{e.title}</span>)}</div>}
            <Timeline items={today} nowLine />
            {events && meetings && !today.length && <div className="empty">Nothing on your calendar today and nothing recorded yet.</div>}
            {events && !events.length && <SetupHelp />}
            {!!tomorrow.length && <><div className="day-sep" style={{ marginTop: 14 }}>Tomorrow</div><Timeline items={tomorrow} /></>}
          </div>
          <div>
            <h2 className="h">Focus <span className="spacer" /><button className="btn ghost sm" onClick={() => navigate('#/tasks')}>Tasks <ArrowRight size={13} /></button></h2>
            {focus.map((t) => (
              <div key={t.id} className="check">
                <input type="checkbox" onChange={() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: 'done' } }).catch((e) => toast(e.message))} />
                <span style={{ flex: 1 }} dir="auto">{t.title}</span>
                <Due due={t.due} status={t.status} /><Owner name={t.owner} />
              </div>
            ))}
            {tasks && !focus.length && <div className="empty">Nothing due in the next two days. {open.length ? `${open.length} open in the backlog.` : 'Add tasks from Tasks or meeting action items.'}</div>}
            {open.some((t) => t.due && t.due < todayIso()) && <div className="faint small" style={{ padding: 8 }}>Overdue items are marked red.</div>}
          </div>
        </div>
      </div>
    </>
  );
}
