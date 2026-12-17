import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Mic } from 'lucide-react';
import { api, navigate, useApi, todayIso, fmtTime, fmtDur } from '../api';
import { press } from '../components/Sidebar';
import Editor from '../components/Editor';
import Backlinks from '../components/Backlinks';
import { Due } from './Tasks';
import { toast } from '../App';

// YYYY-MM-DD plus n days, in local time
const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

// Daily note: that day's meetings and due tasks above a free editor. Quick capture (⌘⇧N) appends here.
export default function Journal({ date: d }: { date?: string }) {
  const date = d || todayIso();
  const { data: j, reload } = useApi<any>(`/journal/${date}`, ['meeting', 'tasks']);
  const [gen, setGen] = useState(0);
  useEffect(() => {
    const f = () => { reload(); setGen((g) => g + 1); };  // remount the editor with the appended text
    window.addEventListener('om-journal', f);
    return () => window.removeEventListener('om-journal', f);
  }, [reload]);
  if (!j || j.date !== date) return null;
  const isToday = date === todayIso();
  return (
    <>
      <div className="topbar">
        <div className="crumbs">📓 Journal / {j.title}</div>
        <button className="icon-btn" title="Previous day" onClick={() => navigate(`#/journal/${shift(date, -1)}`)}><ChevronLeft size={16} /></button>
        {!isToday && <button className="btn ghost sm" onClick={() => navigate('#/journal')}>Today</button>}
        <button className="icon-btn" title="Next day" onClick={() => navigate(`#/journal/${shift(date, 1)}`)}><ChevronRight size={16} /></button>
      </div>
      <div className="page">
        <h1 className="h" style={{ marginTop: 40 }}>{j.title}</h1>
        <div className="sub">{isToday ? 'Today. ' : ''}Jot anything here. Type [[ to link a page, meeting or person. ⌘⇧N adds a note from anywhere.</div>
        {(!!j.meetings.length || !!j.tasks.length) && (
          <div className="grid2 journal-day">
            <div>
              <div className="peek-h">Meetings</div>
              {j.meetings.map((m: any) => (
                <div key={m.id} className="list-item" {...press(() => navigate(`#/meeting/${m.id}`))}>
                  <Mic size={14} color="var(--icon)" /><span className="t" dir="auto" style={{ flex: 1 }}>{m.title}</span>
                  <span className="small muted">{fmtTime(m.started_at)}{m.ended_at ? `, ${fmtDur(m.started_at, m.ended_at)}` : ''}</span>
                </div>
              ))}
              {!j.meetings.length && <div className="faint small">No meetings recorded.</div>}
            </div>
            <div>
              <div className="peek-h">Tasks due</div>
              {j.tasks.map((t: any) => (
                <div key={t.id} className={`check ${t.status === 'done' ? 'done' : ''}`}>
                  <input type="checkbox" checked={t.status === 'done'} onChange={() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: t.status === 'done' ? 'todo' : 'done' } }).catch((e) => toast(e.message))} />
                  <span className="body" dir="auto">{t.title}</span><Due due={t.due} status={t.status} />
                </div>
              ))}
              {!j.tasks.length && <div className="faint small">Nothing due.</div>}
            </div>
          </div>
        )}
        <Editor key={`${j.id}:${gen}`} pageId={j.id} initial={j.content} />
        <Backlinks kind="page" id={j.id} />
      </div>
    </>
  );
}
