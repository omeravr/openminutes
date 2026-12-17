import { useState } from 'react';
import { RefreshCw, Video, MapPin, Users, FileText, Circle } from 'lucide-react';
import { api, navigate, useApi, fmtTime, dayLabel } from '../api';
import { toast } from '../App';

export function EventRow({ e }: { e: any }) {
  const now = Date.now(), s = Date.parse(e.start), en = Date.parse(e.end);
  const room = e.attendees.find((a: any) => a.room);
  const people = e.attendees.filter((a: any) => !a.room);
  // join links already get a button; strip them (and the room suffix) from the location text
  const place = (room?.name || e.location || '').replace(/https?:\/\/\S+/g, '').split(/;\s*/).map((x: string) => x.trim().replace(/ - Meeting Room$/, '')).filter(Boolean).join(', ');
  return (
    <div className={`event ${en < now ? 'past' : ''} ${s <= now && en >= now ? 'now' : ''}`}>
      <div className="bar" />
      <div className="time-col">{fmtTime(e.start)}<div className="faint small">{fmtTime(e.end)}</div></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 500 }} dir="auto">{e.title}</div>
        <div className="row wrap small muted" style={{ marginTop: 3, gap: 10 }}>
          {place && <span className="row" style={{ gap: 3, minWidth: 0 }}><MapPin size={12} style={{ flexShrink: 0 }} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{place}</span></span>}
          {!!people.length && <span className="row" style={{ gap: 3 }} title={people.map((p: any) => p.name || p.email).join(', ')}><Users size={12} />{people.length}</span>}
          {e.organizer && <span title={e.organizer}>by {e.organizer.split('@')[0]}</span>}
        </div>
      </div>
      <div className="row">
        {e.meeting && <button className="btn sm" onClick={() => navigate(`#/meeting/${e.meeting.id}`)}><FileText size={13} />Notes</button>}
        {e.join_url && en > now && <a className="btn sm primary" href={e.join_url} target="_blank"><Video size={13} />Join</a>}
        {!e.meeting && s - now < 15 * 60e3 && en > now && <button className="btn sm" title="Start recording now" onClick={() => api('/record/start', { method: 'POST' }).catch((err) => toast(err.message))}><Circle size={9} fill="var(--red)" color="var(--red)" />Record</button>}
      </div>
    </div>
  );
}

export default function CalendarView() {
  const { data: events, reload } = useApi<any[]>(useState(() => `/calendar?from=${new Date(new Date().toDateString()).toISOString()}&to=${new Date(Date.now() + 14 * 86400e3).toISOString()}`)[0]);
  const [syncing, setSyncing] = useState(false);
  const [info, setInfo] = useState<any>(null);
  const sync = async () => {
    setSyncing(true);
    try { const r = await api('/calendar/sync', { method: 'POST' }); setInfo(r); reload(); } catch (e: any) { toast(e.message); }
    setSyncing(false);
  };
  const days: Record<string, any[]> = {};
  for (const e of events || []) (days[dayLabel(e.start)] ||= []).push(e);
  return (
    <>
      <div className="topbar"><div className="crumbs">📅 Calendar</div>{info && !syncing && <span className="inline-ok">Synced {info.count} events</span>}<button className="btn sm" onClick={sync} disabled={syncing}><RefreshCw size={13} />{syncing ? 'Syncing...' : 'Sync'}</button></div>
      <div className="page">
        <h1 className="h">Calendar</h1>
        <div className="sub">Your next two weeks. Recordings started during an event get its title, attendees and room.</div>
        {info && !info.eventkit && !info.ics && <SetupHelp />}
        {Object.entries(days).map(([d, es]) => <div key={d}><h2 className="h">{d}</h2>{es.map((e) => <EventRow key={e.id} e={e} />)}</div>)}
        {events && !events.length && <SetupHelp />}
      </div>
    </>
  );
}

export function SetupHelp() {
  return (
    <div className="callout yellow" style={{ display: 'block' }}>
      <b>Connect your calendar</b> (no Microsoft admin approval needed). Either:
      <ol style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
        <li>Add your work account in <b>System Settings &gt; Internet Accounts &gt; Microsoft Exchange</b>, tick Calendars, then press Sync and allow calendar access, or</li>
        <li>In Outlook on the web: <b>Settings &gt; Calendar &gt; Shared calendars &gt; Publish a calendar</b>, copy the ICS link and paste it in <a href="#/settings">Settings</a>.</li>
      </ol>
    </div>
  );
}
