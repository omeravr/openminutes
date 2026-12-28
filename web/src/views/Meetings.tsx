import { useEffect, useRef, useState } from 'react';
import { Upload, Circle, Mic, Search, Loader2 } from 'lucide-react';
import { api, navigate, useApi, fmtTime, fmtDur, dayLabel } from '../api';
import { meetingMenu } from '../components/MeetingMenu';
import { toast } from '../App';
import Meeting from './Meeting';

export const StatusPill = ({ m }: { m: any }) => ({
  recording: <span className="pill red"><span className="pulse" style={{ width: 7, height: 7 }} />Recording</span>,
  processing: <span className="pill blue">{m.progress ? `${Math.round(m.progress.p * 100)}%` : 'Processing'}</span>,
  failed: <span className="pill red">Failed</span>,
} as any)[m.status] || null;

const editable = (el: Element | null) => !!el?.closest('input,textarea,select,[contenteditable="true"]');

// Apple Mail style: list on the left, the selected meeting on the right. Narrow windows show one pane at a time.
export default function Meetings({ id, tab }: { id?: string; tab?: string }) {
  const { data } = useApi<any[]>('/meetings', ['meeting']);
  const [q, setQ] = useState('');
  const [uploading, setUploading] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const searchEl = useRef<HTMLInputElement>(null);
  const list = (data || []).filter((m) => !q || `${m.title} ${m.gist || ''}`.toLowerCase().includes(q.toLowerCase()));
  const sel = id || list[0]?.id;  // wide window with nothing picked: show the newest, like Mail
  const byDay: Record<string, any[]> = {};
  for (const m of list) (byDay[dayLabel(m.started_at)] ||= []).push(m);

  const upload = async (f: File) => {
    setUploading(f.name);
    try {
      const m = await api('/meetings/upload', { raw: f, headers: { 'x-filename': encodeURIComponent(f.name), 'content-type': 'application/octet-stream' } });
      navigate(`#/meeting/${m.id}`);
    } catch (e: any) { toast(e.message); }
    setUploading('');
  };

  // keep the selected row visible
  useEffect(() => { listEl.current?.querySelector('.mitem.sel')?.scrollIntoView({ block: 'nearest' }); }, [sel, data]);

  // arrows move the selection, Enter opens, Escape goes back to the list
  const ref = useRef({ list, sel });
  ref.current = { list, sel };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.modal, .popover')) return;
      const el = document.activeElement, inSearch = el === searchEl.current;
      if (editable(el) && !inSearch) return;
      const { list, sel } = ref.current;
      const i = list.findIndex((m) => m.id === sel);
      const inList = inSearch || el === listEl.current || el === document.body;  // arrows inside the detail pane scroll it
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && inList) {
        const next = list[Math.min(list.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (!next) return;
        e.preventDefault();
        if (inSearch) searchEl.current!.blur();
        listEl.current?.focus();
        navigate(`#/meeting/${next.id}`, true);
      } else if (e.key === 'Enter' && sel && inList) {
        e.preventDefault();
        navigate(`#/meeting/${sel}`);
        (document.querySelector('.split-detail') as HTMLElement)?.focus();
      } else if (e.key === 'Escape') {
        if (inSearch && q) { setQ(''); return; }
        if (id) navigate('#/meetings');
        setTimeout(() => listEl.current?.focus());
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [id, q]);

  return (
    <div className={`split ${id ? 'has-sel' : ''}`}>
      <div className="split-list">
        <div className="topbar">
          <div className="crumbs"><b className="list-title">Meetings</b>{data && <span className="faint small"> {data.length}</span>}</div>
          <button className="btn ghost sm" title="Upload a recording" onClick={() => file.current?.click()} disabled={!!uploading}>{uploading ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}</button>
          <button className="btn sm rec" onClick={() => api('/record/start', { method: 'POST' }).catch((e) => toast(e.message))}><Circle size={9} fill="#fff" />Record</button>
          <input ref={file} type="file" accept="audio/*,video/*,.m4a,.mp3,.wav,.mp4" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </div>
        <div className="split-search">
          <Search size={14} />
          <input ref={searchEl} placeholder="Search meetings" dir="auto" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {uploading && <div className="inline-status"><Loader2 size={13} className="spin" />Uploading {uploading}...</div>}
        <div className="split-items" ref={listEl} tabIndex={0} aria-label="Meetings" role="listbox">
          {Object.entries(byDay).map(([day, ms]) => (
            <div key={day}>
              <div className="split-day">{day}</div>
              {ms.map((m) => (
                <div key={m.id} role="option" aria-selected={m.id === sel} className={`mitem ${m.id === sel ? 'sel' : ''} ${m.id === sel && id ? 'picked' : ''}`} onClick={() => navigate(`#/meeting/${m.id}`)} onContextMenu={meetingMenu(m.id, m.title)}>
                  <div className="row">
                    <span className="t" dir="auto">{m.title}</span>
                    <span className="when">{fmtTime(m.started_at)}</span>
                  </div>
                  <div className="meta">
                    {m.ended_at && <span>{fmtDur(m.started_at, m.ended_at)}</span>}
                    {m.app && <span>{m.app}</span>}
                    {!!m.attendees?.length && <span>{m.attendees.filter((a: any) => !a.room).length} people</span>}
                    <StatusPill m={m} />
                  </div>
                  {m.gist && <div className="gist" dir="auto">{m.gist}</div>}
                </div>
              ))}
            </div>
          ))}
          {data && !!data.length && !list.length && <div className="empty">No meetings match "{q}".</div>}
          {data && !data.length && (
            <div className="callout blue" style={{ margin: 12 }}>
              <Mic size={18} style={{ flexShrink: 0 }} />
              <div>No meetings yet. When Zoom, Teams, Slack or a browser call starts using your mic, OpenMinutes asks if it should record. You can also press <b>Record</b> or use the menu bar icon.</div>
            </div>
          )}
        </div>
      </div>
      <div className="split-detail" tabIndex={-1}>
        {sel ? <Meeting id={sel} key={sel} tab={tab} /> : data && <div className="empty" style={{ marginTop: '30vh' }}><Mic size={28} /><div>Select a meeting to see its summary, action items and transcript.</div></div>}
      </div>
    </div>
  );
}
