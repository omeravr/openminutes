import { useEffect, useMemo, useState } from 'react';
import { Kanban, Table2, CalendarDays, Plus, Trash2, Mic, ExternalLink, X } from 'lucide-react';
import { api, navigate, useApi, useEscape, useFlash, initials, colorFor, todayIso, fmtDate } from '../api';
import { press } from '../components/Sidebar';

export const STATUSES = [
  { id: 'todo', label: 'Not started', color: 'gray', dot: '#91918e' },
  { id: 'doing', label: 'In progress', color: 'blue', dot: '#337ea9' },
  { id: 'blocked', label: 'Blocked', color: 'red', dot: '#e03e3e' },
  { id: 'done', label: 'Done', color: 'green', dot: '#448361' },
];
export const PRIORITIES = [
  { id: 'urgent', label: 'Urgent', color: 'red' },
  { id: 'high', label: 'High', color: 'orange' },
  { id: 'medium', label: 'Medium', color: 'yellow' },
  { id: 'low', label: 'Low', color: 'gray' },
];

// "Fix login @dana #web !high tomorrow ABC-123" -> fields
export function parseQuick(s: string) {
  const out: any = {};
  let t = s;
  t = t.replace(/(^|\s)@(\S+)/, (_, a, v) => { out.owner = v; return a; });
  t = t.replace(/(^|\s)#(\S+)/, (_, a, v) => { out.project = v; return a; });
  t = t.replace(/(^|\s)!(urgent|high|medium|low)\b/i, (_, a, v) => { out.priority = v.toLowerCase(); return a; });
  t = t.replace(/\b([A-Z][A-Z0-9]+-\d+)\b/, (m) => { out.jira = m; return m; });
  const d = new Date();
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  t = t.replace(/(^|\s)(today|tomorrow|next week|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})(?=\s|$)/i, (m, a, v) => {
    const l = v.toLowerCase();
    let due: Date | null = null;
    if (l === 'today') due = d;
    else if (l === 'tomorrow') due = new Date(+d + 86400e3);
    else if (l === 'next week') due = new Date(+d + 7 * 86400e3);
    else if (/^\d{4}-/.test(l)) { out.due = l; return a; }
    else if (/\//.test(l)) { const [dd, mm] = l.split('/').map(Number); due = new Date(d.getFullYear(), mm - 1, dd); if (+due < +d - 86400e3) due.setFullYear(d.getFullYear() + 1); }
    else { const i = days.findIndex((x) => x.startsWith(l.slice(0, 3))); if (i < 0) return m; due = new Date(d); due.setDate(d.getDate() + ((i - d.getDay() + 7) % 7 || 7)); }
    out.due = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    return a;
  });
  out.title = t.replace(/\s+/g, ' ').trim();
  return out;
}

export const Due = ({ due, status }: { due?: string; status?: string }) => {
  if (!due) return null;
  const late = status !== 'done' && due < todayIso();
  const today = due === todayIso();
  return <span className={`pill ${late ? 'red' : today ? 'orange' : 'gray'}`}>{late ? 'Overdue · ' : ''}{today ? 'Today' : fmtDate(due)}</span>;
};
export const Owner = ({ name }: { name?: string }) => name ? <span className="avatar" style={{ background: colorFor(name) }} title={name}>{initials(name)}</span> : null;
const Prio = ({ p }: { p: string }) => { const x = PRIORITIES.find((y) => y.id === p); return x && p !== 'medium' ? <span className={`pill ${x.color}`}>{x.label}</span> : null; };

export default function Tasks({ openId }: { openId?: string }) {
  const { data: tasks, setData } = useApi<any[]>('/tasks', ['tasks']);
  const [view, setView] = useState<'board' | 'table' | 'due'>((localStorage.getItem('tasks.view') as any) || 'board');
  const [filter, setFilter] = useState('');
  const [owner, setOwner] = useState('');
  const [project, setProject] = useState('');
  const [showDone, setShowDone] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { if (openId) setOpen(openId); }, [openId]);  // #/tasks/<id> from Cmd+K
  const [quick, setQuick] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const all = tasks || [];
  const owners = [...new Set(all.map((t) => t.owner).filter(Boolean))].sort();
  const projects = [...new Set(all.map((t) => t.project).filter(Boolean))].sort();
  const shown = useMemo(() => all.filter((t) =>
    (!filter || `${t.title} ${t.notes} ${t.jira} ${t.project}`.toLowerCase().includes(filter.toLowerCase())) &&
    (!owner || t.owner === owner) && (!project || t.project === project) && (showDone || t.status !== 'done')), [all, filter, owner, project, showDone]);

  const patch = (id: string, p: any) => {
    setData((ts) => ts!.map((t) => (t.id === id ? { ...t, ...p } : t)));
    api(`/tasks/${id}`, { method: 'PATCH', body: p });
  };
  const add = async (fields: any) => {
    const t = await api('/tasks', { body: { project, owner, ...fields } });
    setData((ts) => [t, ...(ts || [])]);
    return t;
  };
  const setV = (v: any) => { setView(v); localStorage.setItem('tasks.view', v); };
  const current = all.find((t) => t.id === open);

  return (
    <>
      <div className="topbar"><div className="crumbs">✅ Tasks</div></div>
      <div className="page wide">
        <h1 className="h">Tasks</h1>
        <div className="sub">Everything you own. Type <span className="kbd">@owner</span> <span className="kbd">#project</span> <span className="kbd">!high</span> <span className="kbd">friday</span> <span className="kbd">ABC-123</span> when adding.</div>
        <div className="toolbar">
          <div className="seg">
            <button className={view === 'board' ? 'on' : ''} onClick={() => setV('board')}><Kanban size={14} />Board</button>
            <button className={view === 'table' ? 'on' : ''} onClick={() => setV('table')}><Table2 size={14} />Table</button>
            <button className={view === 'due' ? 'on' : ''} onClick={() => setV('due')}><CalendarDays size={14} />By due date</button>
          </div>
          <span className="spacer" />
          <input className="input" aria-label="Filter tasks" placeholder="Filter..." dir="auto" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 170 }} />
          <select className="input" aria-label="Owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">All owners</option>{owners.map((o) => <option key={o}>{o}</option>)}</select>
          <select className="input" aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}><option value="">All projects</option>{projects.map((o) => <option key={o}>{o}</option>)}</select>
          <label className="row small muted"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />Show done</label>
        </div>
        <input className="quickadd" aria-label="Add a task" placeholder="+ Add a task and press Enter…" value={quick} onChange={(e) => setQuick(e.target.value)}
          onKeyDown={async (e) => { if (e.key === 'Enter' && quick.trim()) { await add(parseQuick(quick)); setQuick(''); } }} style={{ marginBottom: 18 }} dir="auto" />

        {view === 'board' && (
          <div className="board">
            {STATUSES.map((s) => {
              const col = shown.filter((t) => t.status === s.id);
              return (
                <div key={s.id} className={`col ${over === s.id ? 'over' : ''}`} style={{ background: s.id === 'todo' ? 'var(--side)' : `var(--bg-${s.color})` }}
                  onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={() => setOver(null)}
                  onDrop={() => { if (dragId) patch(dragId, { status: s.id }); setOver(null); setDragId(null); }}>
                  <div className="col-head"><span className={`pill ${s.color}`}><span className="dot" style={{ background: s.dot }} />{s.label}</span><span className="faint">{col.length}</span></div>
                  {col.map((t) => (
                    <div key={t.id} className={`tcard ${dragId === t.id ? 'dragging' : ''}`} draggable onDragStart={() => setDragId(t.id)} onDragEnd={() => setDragId(null)} {...press(() => setOpen(t.id))}>
                      <div className="t" dir="auto">{t.title}</div>
                      <div className="meta">
                        <Prio p={t.priority} /><Due due={t.due} status={t.status} />
                        {t.project && <span className="pill purple">{t.project}</span>}
                        {t.jira && <span className="pill gray">{t.jira}</span>}
                        {t.meeting_id && <span className="faint" title={t.meeting_title}><Mic size={12} /></span>}
                        <span className="spacer" /><Owner name={t.owner} />
                      </div>
                    </div>
                  ))}
                  <div className="add-row" {...press(async () => { const t = await add({ title: 'New task', status: s.id }); setOpen(t.id); })} aria-label={`New ${s.label} task`}><Plus size={14} />New</div>
                </div>
              );
            })}
          </div>
        )}

        {view === 'table' && (
          <div style={{ overflowX: 'auto' }}><table className="db" style={{ minWidth: 820 }}>
            <thead><tr><th style={{ width: '38%' }}>Task</th><th style={{ width: 130 }}>Status</th><th>Priority</th><th>Due</th><th>Owner</th><th>Project</th><th>Jira</th><th /></tr></thead>
            <tbody>
              {shown.map((t) => (
                <tr key={t.id}>
                  <td><input className="cell" defaultValue={t.title} dir="auto" onBlur={(e) => e.target.value !== t.title && patch(t.id, { title: e.target.value })} /></td>
                  <td><select className="cell" value={t.status} onChange={(e) => patch(t.id, { status: e.target.value })}>{STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></td>
                  <td><select className="cell" value={t.priority} onChange={(e) => patch(t.id, { priority: e.target.value })}>{PRIORITIES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></td>
                  <td><input className="cell" type="date" value={t.due || ''} onChange={(e) => patch(t.id, { due: e.target.value || null })} /></td>
                  <td><input className="cell" defaultValue={t.owner} onBlur={(e) => e.target.value !== t.owner && patch(t.id, { owner: e.target.value })} /></td>
                  <td><input className="cell" defaultValue={t.project} onBlur={(e) => e.target.value !== t.project && patch(t.id, { project: e.target.value })} /></td>
                  <td><input className="cell" defaultValue={t.jira} onBlur={(e) => e.target.value !== t.jira && patch(t.id, { jira: e.target.value })} /></td>
                  <td style={{ width: 36 }}><button className="icon-btn" title="Open" onClick={() => setOpen(t.id)}><ExternalLink size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}

        {view === 'due' && (() => {
          const groups: [string, any[]][] = [
            ['Overdue', shown.filter((t) => t.due && t.due < todayIso() && t.status !== 'done')],
            ['Today', shown.filter((t) => t.due === todayIso() && t.status !== 'done')],
            ['Next 7 days', shown.filter((t) => t.due && t.due > todayIso() && t.due <= todayIso(7) && t.status !== 'done')],
            ['Later', shown.filter((t) => t.due && t.due > todayIso(7) && t.status !== 'done')],
            ['No date', shown.filter((t) => !t.due && t.status !== 'done')],
          ];
          return groups.map(([g, ts]) => ts.length ? (
            <div key={g}>
              <h2 className="h">{g} <span className="faint small">{ts.length}</span></h2>
              {ts.map((t) => (
                <div key={t.id} className="check" onClick={() => setOpen(t.id)} style={{ cursor: 'pointer' }}>
                  <input type="checkbox" checked={t.status === 'done'} onClick={(e) => e.stopPropagation()} onChange={(e) => patch(t.id, { status: e.target.checked ? 'done' : 'todo' })} />
                  <span style={{ flex: 1 }} dir="auto">{t.title}</span>
                  <Prio p={t.priority} />{t.project && <span className="pill purple">{t.project}</span>}<Due due={t.due} status={t.status} /><Owner name={t.owner} />
                </div>
              ))}
            </div>
          ) : null);
        })()}
        {tasks && !all.length && <div className="empty">No tasks yet. Add one above, or turn meeting action items into tasks.</div>}
        {!!all.length && !shown.length && view !== 'board' && <div className="empty">No tasks match these filters.</div>}
      </div>

      {current && <TaskDrawer t={current} patch={patch} onClose={() => { setOpen(null); if (openId) navigate('#/tasks', true); }} onDelete={() => { api(`/tasks/${current.id}`, { method: 'DELETE' }); setData((ts) => ts!.filter((x) => x.id !== current.id)); setOpen(null); }} />}
    </>
  );
}

function TaskDrawer({ t, patch, onClose: close, onDelete }: any) {
  const { data: settings } = useApi<any>('/settings');
  // blur first so the focused field's onBlur saves; unmounting does not fire blur
  const onClose = () => { (document.activeElement as HTMLElement | null)?.blur(); close(); };
  useEscape(onClose);
  const [armed, arm] = useFlash(3000);
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <div className="drawer">
        <div className="row" style={{ position: 'absolute', top: 12, right: 12 }}>
          {armed ? <button className="icon-btn confirm" title="Click again to delete" onClick={onDelete}>Delete?</button>
            : <button className="icon-btn" title="Delete" onClick={() => arm('y')}><Trash2 size={16} /></button>}
          <button className="icon-btn" title="Close (Esc)" onClick={onClose}><X size={16} /></button>
        </div>
        <textarea className="page-title" aria-label="Task title" style={{ fontSize: 28, resize: 'none' }} rows={2} defaultValue={t.title} dir="auto" key={t.id} autoFocus={t.title === 'New task'} onFocus={(e) => t.title === 'New task' && e.target.select()}
          onBlur={(e) => e.target.value !== t.title && patch(t.id, { title: e.target.value })} />
        <div className="props">
          <div className="k">Status</div><div className="v"><select className="input" aria-label="Status" value={t.status} onChange={(e) => patch(t.id, { status: e.target.value })}>{STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>
          <div className="k">Priority</div><div className="v"><select className="input" aria-label="Priority" value={t.priority} onChange={(e) => patch(t.id, { priority: e.target.value })}>{PRIORITIES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>
          <div className="k">Due</div><div className="v"><input className="input" aria-label="Due" type="date" value={t.due || ''} onChange={(e) => patch(t.id, { due: e.target.value || null })} /></div>
          <div className="k">Owner</div><div className="v"><input className="input" aria-label="Owner" defaultValue={t.owner} key={t.id + 'o'} onBlur={(e) => patch(t.id, { owner: e.target.value })} /></div>
          <div className="k">Project</div><div className="v"><input className="input" aria-label="Project" defaultValue={t.project} key={t.id + 'p'} onBlur={(e) => patch(t.id, { project: e.target.value })} /></div>
          <div className="k">Jira</div><div className="v"><input className="input" aria-label="Jira" defaultValue={t.jira} key={t.id + 'j'} placeholder="ABC-12345" onBlur={(e) => patch(t.id, { jira: e.target.value.trim() })} />
            {t.jira && settings?.jiraUrl && <a href={`${settings.jiraUrl}/browse/${t.jira}`} target="_blank" className="btn sm ghost"><ExternalLink size={13} />Open</a>}</div>
          {t.meeting_id && <><div className="k">From meeting</div><div className="v"><span className="pill blue" style={{ cursor: 'pointer' }} onClick={() => navigate(`#/meeting/${t.meeting_id}`)}><Mic size={12} />{t.meeting_title || 'Meeting'}</span></div></>}
        </div>
        <div style={{ borderTop: '1px solid var(--border)', margin: '14px 0' }} />
        <textarea className="input" style={{ width: '100%', minHeight: 220, border: 0, padding: 0, boxShadow: 'none', resize: 'vertical', lineHeight: 1.6 }} placeholder="Notes…" aria-label="Notes" dir="auto"
          defaultValue={t.notes} key={t.id + 'n'} onBlur={(e) => e.target.value !== t.notes && patch(t.id, { notes: e.target.value })} />
      </div>
    </>
  );
}
