import { Mic, Plus } from 'lucide-react';
import { api, navigate, useApi, initials, colorFor, fmtDate, fmtTime, hrefFor } from '../api';
import { press } from '../components/Sidebar';
import Backlinks from '../components/Backlinks';
import { Due } from './Tasks';
import { toast } from '../App';

const Avatar = ({ name, size = 22 }: { name: string; size?: number }) =>
  <span className="avatar" style={{ background: colorFor(name), width: size, height: size, fontSize: size * 0.42 }}>{initials(name)}</span>;

export function People() {
  const { data: people } = useApi<any[]>('/persons', ['meeting', 'tasks']);
  return (
    <>
      <div className="topbar"><div className="crumbs">People</div></div>
      <div className="page">
        <h1 className="h">People</h1>
        <div className="sub">Everyone from your meeting attendees, named speakers and task owners.</div>
        <div style={{ marginTop: 18 }}>
          {people?.map((p) => (
            <div key={p.name} className="list-item" {...press(() => navigate(hrefFor('person', p.name)))}>
              <Avatar name={p.name} />
              <div style={{ flex: 1, minWidth: 0 }}><div className="t" dir="auto">{p.name}</div>{p.email && p.email !== p.name && <div className="faint small">{p.email}</div>}</div>
              <span className="small muted">{p.meetings} meeting{p.meetings === 1 ? '' : 's'}</span>
              {!!p.open_tasks && <span className="pill gray">{p.open_tasks} open</span>}
            </div>
          ))}
          {people && !people.length && <div className="empty">No people yet. They appear once meetings have attendees or named speakers, or tasks have owners.</div>}
        </div>
      </div>
    </>
  );
}

export function Person({ name }: { name: string }) {
  const { data: p, error, reload } = useApi<any>(`/persons/${encodeURIComponent(name)}`, ['meeting', 'tasks', 'pages']);
  if (error) return <div className="page"><div className="empty">No one called "{name}" in your meetings or tasks.</div></div>;
  if (!p) return null;
  const addTask = (a: any) => api(`/meetings/${a.meeting_id}/tasks`, { body: { items: [{ task: a.task, owner: p.name, due: a.due }] } }).then(reload).catch((e) => toast(e.message));
  return (
    <>
      <div className="topbar"><div className="crumbs"><span className="crumb-link" {...press(() => navigate('#/people'))}>People</span> / {p.name}</div></div>
      <div className="page">
        <div className="row" style={{ gap: 14, marginTop: 30 }}>
          <Avatar name={p.name} size={52} />
          <div><h1 className="h" style={{ margin: 0 }} dir="auto">{p.name}</h1><div className="sub" style={{ margin: 0 }}>{[p.email, `${p.meetings.length} meeting${p.meetings.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</div></div>
        </div>

        <h2 className="h">Open tasks <span className="faint" style={{ fontWeight: 400 }}>{p.tasks.length || ''}</span></h2>
        {p.tasks.map((t: any) => (
          <div key={t.id} className="check">
            <input type="checkbox" onChange={() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: 'done' } }).catch((e) => toast(e.message))} />
            <span className="body" dir="auto" {...press(() => navigate(`#/tasks/${t.id}`))} style={{ cursor: 'pointer' }}>{t.title}</span><Due due={t.due} status={t.status} />
          </div>
        ))}
        {!p.tasks.length && <div className="faint small" style={{ padding: '4px 6px' }}>No open tasks.</div>}

        {!!p.action_items.length && <>
          <h2 className="h">Action items from meetings <span className="faint" style={{ fontWeight: 400 }}>{p.action_items.length}</span></h2>
          {p.action_items.map((a: any, i: number) => (
            <div key={i} className="check">
              <span className="box" />
              <div className="body" dir="auto">{a.task}{a.due && <span className="pill orange">{a.due}</span>}
                <div className="faint small"><span className="crumb-link" {...press(() => navigate(`#/meeting/${a.meeting_id}`))}>{a.meeting_title}</span>, {fmtDate(a.started_at)}</div></div>
              <span className="acts"><button className="btn sm" onClick={() => addTask(a)}><Plus size={13} />Task</button></span>
            </div>
          ))}
        </>}

        <h2 className="h">Meetings <span className="faint" style={{ fontWeight: 400 }}>{p.meetings.length || ''}</span></h2>
        {p.meetings.map((m: any) => (
          <div key={m.id} className="list-item" {...press(() => navigate(`#/meeting/${m.id}`))}>
            <Mic size={15} color="var(--icon)" /><span className="t" dir="auto" style={{ flex: 1 }}>{m.title}</span>
            <span className="small muted">{fmtDate(m.started_at)}, {fmtTime(m.started_at)}</span>
          </div>
        ))}
        {!p.meetings.length && <div className="faint small" style={{ padding: '4px 6px' }}>Not in any recorded meeting yet.</div>}

        <Backlinks kind="person" id={p.name} data={p} />
      </div>
    </>
  );
}
