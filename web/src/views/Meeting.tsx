import { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, AudioLines, FileText, Users, RefreshCw, Copy, Plus, Check, Trash2, Play, Pause, Square, AppWindow, CalendarDays, Languages, MapPin, Loader2, Circle } from 'lucide-react';
import LiveBox from '../components/LiveBox';
import { api, navigate, useApi, useEvent, useEscape, useFlash, fmtDate, fmtTime, fmtDur, colorFor, initials, byOwner } from '../api';
import { Elapsed, pauseRec, stopRec } from '../components/Sidebar';
import Editor from '../components/Editor';
import Backlinks from '../components/Backlinks';
import { toast } from '../App';

const ts = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export default function Meeting({ id, tab: routeTab }: { id: string; tab?: string }) {
  const { data: m, setData, reload } = useApi<any>(`/meetings/${id}`);
  const { data: page } = useApi<any>(m?.page_id ? `/pages/${m.page_id}` : null);
  const { data: people } = useApi<any[]>('/people');
  const { data: tasks } = useApi<any[]>('/tasks', ['tasks']);
  const { data: rec } = useApi<any>('/status', ['status']);
  const { data: settings } = useApi<any>('/settings');
  const [langChanged, setLangChanged] = useState(false);
  // the tab lives in the URL (#/meeting/<id>?tab=...) so the sidebar can link straight to it
  const tab = routeTab === 'actions' ? 'summary' : routeTab || (m?.status === 'recording' ? 'transcript' : 'summary');
  const setTab = (t: string) => navigate(`#/meeting/${id}?tab=${t}`, true);
  useEffect(() => { if (routeTab === 'actions' && m) document.getElementById('actions')?.scrollIntoView({ block: 'start' }); }, [routeTab, !!m]);
  const [flash, setFlash] = useFlash();
  const [armed, arm] = useFlash(3000);
  const [jump, setJump] = useState<{ t: number } | null>(null);
  const goTo = (t: number) => { setTab('transcript'); setJump({ t }); };
  const [busy, setBusy] = useState('');
  useEvent('meeting', (u) => { if (u.id === id && !u.deleted) setData(u); });

  if (!m) return null;
  const names = m.speakers || {};
  const who = (s: string) => names[s]?.name || (s === 'me' ? 'Me' : `Speaker ${s.replace('S', '')}`);
  const mine = (tasks || []).filter((t) => t.meeting_id === id);
  const taskFor = (a: any) => mine.find((t) => t.title === a.task);
  const created = new Set(mine.map((t) => t.title));
  const toggle = (a: any) => run('check', async () => {
    const t = taskFor(a) || (await api<any[]>(`/meetings/${id}/tasks`, { body: { items: [a] } }))[0];
    await api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: t.status === 'done' ? 'todo' : 'done' } });
  });
  const paused = rec?.recording?.meetingId === id && !!rec.recording.paused;
  const ppl = m.attendees.filter((a: any) => !a.room);
  const room = m.attendees.find((a: any) => a.room);
  const live = m.status === 'recording' || m.status === 'processing';
  const s = m.summary;
  const groups = byOwner<any>(s?.action_items || [], settings?.myName);
  const firstOther = groups.findIndex(([o]) => o !== 'For me' && o !== 'Unassigned');

  const run = async (label: string, f: () => Promise<any>) => { setBusy(label); try { await f(); } catch (e: any) { toast(e.message); } setBusy(''); };
  const copyMd = () => {
    const md = [`*${m.title}* (${fmtDate(m.started_at)})`, '', s?.summary || '', '',
      s?.decisions?.length ? `*Decisions*\n${s.decisions.map((d: string) => `- ${d}`).join('\n')}\n` : '',
      s?.action_items?.length ? `*Action items*\n${s.action_items.map((a: any) => `- ${a.task}${a.owner ? ` (${a.owner})` : ''}${a.due ? ` by ${a.due}` : ''}`).join('\n')}` : ''].join('\n');
    navigator.clipboard.writeText(md.trim());
    setFlash('copied');
  };

  return (
    <>
      <div className="topbar">
        <div className="crumbs"><span className="crumb-link" onClick={() => navigate('#/meetings')}>Meetings</span> / <span dir="auto">{m.title}</span></div>
        {m.status === 'ready' && <button className="btn ghost sm" onClick={copyMd}>{flash === 'copied' ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy summary</>}</button>}
        {!live && m.status === 'ready' && <button className="btn ghost sm" title="Record more and add it to this meeting" onClick={() => api('/record/start', { body: { continueOf: id } }).catch((e) => toast(e.message))}><Circle size={10} fill="var(--red)" color="var(--red)" />Continue recording</button>}
        {!live && <button className="btn ghost sm" disabled={!!busy} onClick={() => run('reprocess', () => api(`/meetings/${id}/reprocess`, { method: 'POST' }))}><RefreshCw size={14} />Re-transcribe</button>}
        {armed === 'del'
          ? <><span className="small muted">Delete meeting and recording?</span><button className="btn sm danger-solid" onClick={() => api(`/meetings/${id}`, { method: 'DELETE' }).then(() => navigate('#/meetings')).catch((e) => toast(e.message))}>Delete</button><button className="btn ghost sm" onClick={() => arm(null)}>Cancel</button></>
          : <button className="btn ghost sm" title="Delete meeting" onClick={() => arm('del')}><Trash2 size={14} /></button>}
      </div>
      <div className="page">
        <div className="page-icon" style={{ cursor: 'default' }}>🎙️</div>
        <input className="page-title" defaultValue={m.title} key={m.title} dir="auto"
          onBlur={(e) => e.target.value !== m.title && api(`/meetings/${id}`, { method: 'PATCH', body: { title: e.target.value } })} />
        <div className="props">
          <div className="k"><CalendarDays size={15} />When</div>
          <div className="v">{fmtDate(m.started_at)}, {fmtTime(m.started_at)}{m.ended_at && ` - ${fmtTime(m.ended_at)}`}{m.ended_at && <span className="faint">{fmtDur(m.started_at, m.ended_at)}</span>}</div>
          {m.app && <><div className="k"><AppWindow size={15} />App</div><div className="v"><span className="pill gray">{m.app}</span></div></>}
          <div className="k"><Users size={15} />Attendees</div>
          <div className="v">
            {!!ppl.length && <span className="avatars" title={ppl.map((a: any) => a.name || a.email).join(', ')}>
              {ppl.slice(0, 6).map((a: any) => <span key={a.email || a.name} className="avatar" style={{ background: colorFor(a.name || a.email) }}>{initials(a.name || a.email)}</span>)}
            </span>}
            {!!ppl.length && <span dir="auto">{ppl.slice(0, 3).map((a: any) => a.name || a.email).join(', ')}{ppl.length > 3 && <span className="faint"> +{ppl.length - 3}</span>}</span>}
            {!ppl.length && <span className="faint">No calendar event matched</span>}
            {room && <span className="pill gray"><MapPin size={12} />{room.name.replace(/ - Meeting Room$/, '')}</span>}
          </div>
          <div className="k"><Languages size={15} />Language</div>
          <div className="v">
            <select className="input" style={{ padding: '2px 26px 2px 8px' }} value={m.language || ''} title="Applies to the live transcript right away and to the next (re-)transcription"
              onChange={(e) => api(`/meetings/${id}`, { method: 'PATCH', body: { language: e.target.value || null } }).then((u) => { setData(u); setLangChanged(true); })}>
              <option value="">Auto (from Settings)</option><option value="he">Hebrew</option><option value="en">English</option>
              <option value="ru">Russian</option><option value="uk">Ukrainian</option><option value="ar">Arabic</option>
            </select>
            {!live && langChanged && <button className="btn ghost sm" disabled={!!busy} onClick={() => { setLangChanged(false); run('reprocess', () => api(`/meetings/${id}/reprocess`, { method: 'POST' })); }}><RefreshCw size={13} />Re-transcribe to apply</button>}
          </div>
        </div>

        {m.status === 'recording' && (
          <div className={`status-bar rec ${paused ? 'paused' : ''}`}>
            {paused ? <Pause size={14} fill="currentColor" /> : <span className="pulse" />}
            <div className="grow"><b>{paused ? 'Paused' : 'Recording'}</b> <Elapsed since={rec?.recording?.startedAt || m.started_at} paused={paused} pausedMs={rec?.recording?.pausedMs} pausedAt={rec?.recording?.pausedAt} />
              <span className="small" style={{ opacity: 0.8 }}> {paused ? '- nothing is captured until you resume' : '- mic and call audio. Stops on its own when the call ends.'}</span></div>
            <button className="btn sm" onClick={pauseRec}>{paused ? <><Play size={13} fill="currentColor" />Resume</> : <><Pause size={13} fill="currentColor" />Pause</>}</button>
            <button className="btn sm rec" onClick={stopRec}><Square size={11} fill="currentColor" />Stop</button>
          </div>
        )}
        {m.status === 'processing' && (
          <div className="status-bar">
            <Loader2 size={16} className="spin" color="var(--accent)" />
            <div className="grow">
              <div className="row"><b>{m.progress?.label || 'Processing'}</b><span className="spacer" /><span className="faint small" style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.round((m.progress?.p || 0) * 100)}%</span></div>
              <div className="progress" style={{ margin: '6px 0 4px' }}><div style={{ width: `${Math.max(2, Math.round((m.progress?.p || 0) * 100))}%` }} /></div>
              <div className="faint small">Transcribing locally with Whisper. You can leave this page; it updates on its own.</div>
            </div>
          </div>
        )}
        {m.status === 'failed' && <div className="callout red"><div><b>Processing failed.</b> {m.error} <button className="btn sm" onClick={() => api(`/meetings/${id}/reprocess`, { method: 'POST' })}>Try again</button></div></div>}

        <div className="tabs">
          <button className={`tab ${tab === 'summary' ? 'active' : ''}`} onClick={() => setTab('summary')}><Sparkles size={15} />Summary</button>
          <button className={`tab ${tab === 'notes' ? 'active' : ''}`} onClick={() => setTab('notes')}><FileText size={15} />My notes</button>
          <button className={`tab ${tab === 'transcript' ? 'active' : ''}`} onClick={() => setTab('transcript')}><AudioLines size={15} />Transcript{m.status === 'recording' ? <span className="pulse" style={{ width: 6, height: 6 }} /> : !!m.transcript.length && <span className="n">{m.transcript.length}</span>}</button>
        </div>

        {tab === 'summary' && (s ? (
          <div>
            <p className="lead" dir="auto">{s.summary}</p>
            {!!s.action_items?.length && (
              <>
                <h2 className="h" id="actions">Action items <span className="faint" style={{ fontWeight: 400 }}>{s.action_items.length}</span>
                  <span className="spacer" />
                  <button className="btn sm" onClick={() => run('tasks', async () => {
                    const items = s.action_items.filter((a: any) => !created.has(a.task));
                    if (items.length) await api(`/meetings/${id}/tasks`, { body: { items } });
                    setFlash('added');
                  })}>{flash === 'added' ? <><Check size={13} />Added</> : <><Plus size={13} />Add all to Tasks</>}</button>
                </h2>
                {groups.map(([owner, items], gi) => <div key={owner}>
                  {gi === firstOther && <div className="ai-group">For others</div>}
                  <div className={`ai-owner ${owner === 'For me' || owner === 'Unassigned' ? 'ai-group' : ''}`} dir="auto">{owner}</div>
                {items.map((a: any, i: number) => {
                  const t = taskFor(a);
                  return (
                    <div key={i} className={`check ${t?.status === 'done' ? 'done' : ''}`}>
                      <input type="checkbox" checked={t?.status === 'done'} disabled={busy === 'check'} onChange={() => toggle(a)} title={t ? 'Mark done' : 'Adds it to Tasks and marks it done'} />
                      <div className="body" dir="auto">{a.task}{a.owner && <span className="pill gray">{a.owner}</span>}{a.due && <span className="pill orange">{a.due}</span>}<Cite at={a.at} go={goTo} /></div>
                      <span className="acts">{t ? <button className="btn ghost sm" onClick={() => navigate('#/tasks')}><Check size={13} />In Tasks</button>
                        : <button className="btn sm" onClick={() => api(`/meetings/${id}/tasks`, { body: { items: [a] } }).catch((e) => toast(e.message))}><Plus size={13} />Task</button>}</span>
                    </div>
                  );
                })}</div>)}
              </>
            )}
            {!!s.decisions?.length && <><h2 className="h">Decisions</h2><ul className="clean">{s.decisions.map((d: string, i: number) => <li key={i} dir="auto">{d}</li>)}</ul></>}
            {s.topics?.map((t: any, i: number) => (
              <div key={i}><h2 className="h" dir="auto">{t.title}</h2><ul className="clean">{t.points.map((p: any, j: number) => <li key={j} dir="auto">{p.text ?? p}<Cite at={p.at} go={goTo} /></li>)}</ul></div>
            ))}
            {!!s.open_questions?.length && <><h2 className="h">Open questions</h2><ul className="clean">{s.open_questions.map((d: string, i: number) => <li key={i} dir="auto">{d}</li>)}</ul></>}
            <div style={{ marginTop: 28 }}>
              <button className="btn sm ghost" disabled={!!busy} onClick={() => run('sum', () => api(`/meetings/${id}/resummarize`, { method: 'POST' }).then(setData))}>
                <Sparkles size={13} />{busy === 'sum' ? 'Regenerating...' : 'Regenerate summary'}</button>
              <span className="faint small"> Tip: name the speakers in the transcript first for better owners.</span>
            </div>
          </div>
        ) : <div className="empty">{m.status === 'recording' ? 'The summary is written after you stop recording.' : live ? 'The summary appears here when transcription finishes.' : m.transcript.length ? <>{m.error || 'No summary yet.'} <button className="btn sm" disabled={!!busy} onClick={() => run('sum', () => api(`/meetings/${id}/resummarize`, { method: 'POST' }).then(setData))}><Sparkles size={13} />{busy === 'sum' ? 'Writing...' : 'Generate summary'}</button></> : 'No summary yet. It needs a transcript first.'}</div>)}

        {tab === 'transcript' && m.status === 'recording' && <LiveBox meetingId={id} full paused={paused} />}
        {tab === 'transcript' && m.status !== 'recording' && <Transcript m={m} who={who} people={people || []} onRenamed={reload} jump={jump} />}
        {tab === 'notes' && page && <><div className="faint small" style={{ marginBottom: 6 }}>Your own notes. Type / for blocks, [[ to link a page, meeting or person.</div><Editor pageId={page.id} initial={page.content} /></>}
        {tab === 'notes' && !m.page_id && <div className="empty">No notes page for this meeting.</div>}
        {tab !== 'transcript' && <Backlinks kind="meeting" id={id} />}
      </div>
    </>
  );
}

// Citation: jump to the moment in the transcript a point came from
function Cite({ at, go }: { at?: number; go: (t: number) => void }) {
  return typeof at === 'number' ? <span className="cite" title="Show in transcript" onClick={() => go(at)}>{ts(at)}</span> : null;
}

function Transcript({ m, who, people, onRenamed, jump }: any) {
  const mic = useRef<HTMLAudioElement>(null);
  const sys = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [edit, setEdit] = useState<{ spk: string; x: number; y: number } | null>(null);
  const [custom, setCustom] = useState('');
  useEscape(() => setEdit(null), !!edit);
  const groups = useMemo(() => {
    const out: any[] = [];
    for (const [i, l] of m.transcript.entries()) {
      const last = out[out.length - 1];
      if (last && last.speaker === l.speaker && l.start - last.end < 8) { last.text += ` ${l.text}`; last.end = l.end; last.idx.push(i); }
      else out.push({ ...l, idx: [i] });
    }
    return out;
  }, [m.transcript]);
  const cur = useRef<{ a: HTMLAudioElement; end: () => void } | null>(null);
  useEffect(() => {
    // only the element that is playing the current clip may clear the playing state
    const stop = (e: Event) => { if (cur.current?.a === e.target) setPlaying(null); };
    const fail = (e: Event) => { stop(e); toast('Could not play this recording.'); };
    for (const a of [mic.current, sys.current]) { a?.addEventListener('pause', stop); a?.addEventListener('error', fail); }
    return () => { mic.current?.pause(); sys.current?.pause(); };
  }, []);
  const play = (g: any, i: number) => {
    const a = g.channel === 'mic' ? mic.current : sys.current;
    if (!a) return;
    // drop the previous clip's stop-at-end listener, or it pauses the new clip right away
    if (playing === i) { a.pause(); return; }
    if (cur.current) { cur.current.a.removeEventListener('timeupdate', cur.current.end); if (cur.current.a !== a) cur.current.a.pause(); }
    const end = () => { if (a.currentTime >= g.end + 0.3) a.pause(); };
    cur.current = { a, end };
    a.addEventListener('timeupdate', end);
    a.currentTime = g.start; setPlaying(i);
    a.play().catch((e) => { if (cur.current?.a === a) { setPlaying(null); if (e.name !== 'AbortError') toast(`Could not play audio: ${e.message}`); } });
  };
  useEffect(() => {
    if (!jump) return;
    const i = Math.max(0, groups.findIndex((g) => g.end >= jump.t));
    document.querySelector(`[data-g="${i}"]`)?.scrollIntoView({ block: 'center' });
    play(groups[i], i);
  }, [jump]);
  const rename = async (spk: string, p: { name: string; email?: string }) => {
    setEdit(null); setCustom('');
    await api(`/meetings/${m.id}/speakers`, { body: { speaker: spk, ...p } });
    onRenamed();
    toast(`Saved. ${p.name}'s voice will be recognised in future meetings.`);
  };
  if (!m.transcript.length) return <div className="empty">{m.status === 'ready' ? 'No speech detected.' : 'The transcript appears here when processing finishes.'}</div>;
  const attendees = m.attendees.filter((a: any) => !a.room);
  const options = [...attendees, ...people.filter((p: any) => !attendees.some((a: any) => a.email && a.email === p.email))].slice(0, 40);
  return (
    <div style={{ position: 'relative' }}>
      <audio ref={mic} src={`/api/meetings/${m.id}/audio/mic`} preload="none" />
      <audio ref={sys} src={`/api/meetings/${m.id}/audio/system`} preload="none" />
      <div className="faint small" style={{ marginBottom: 10 }}>Click a name to say who it is (the app learns their voice). Click a time to play that part.</div>
      {groups.map((g, i) => (
        <div key={i} data-g={i} className={`tx-line ${playing === i ? 'playing' : ''}`}>
          <div className="tx-who">
            <span className="avatar" style={{ background: g.speaker === 'me' ? '#2383e2' : colorFor(who(g.speaker)) }} onClick={(e) => setEdit({ spk: g.speaker, x: (e.target as HTMLElement).offsetLeft, y: (e.target as HTMLElement).closest('.tx-line')!.getBoundingClientRect().top - (e.target as HTMLElement).closest('.page')!.getBoundingClientRect().top })}>{initials(who(g.speaker))}</span>
            <div style={{ minWidth: 0 }}>
              <div className="name" dir="auto" title="Say who this is" onClick={(e) => setEdit({ spk: g.speaker, x: 0, y: (e.currentTarget as HTMLElement).closest('.tx-line')!.getBoundingClientRect().top - (e.currentTarget as HTMLElement).closest('.page')!.getBoundingClientRect().top })}>{who(g.speaker)}</div>
              <div className="ts" title="Play this part" onClick={() => play(g, i)}>{playing === i ? <Pause size={9} fill="currentColor" /> : <Play size={9} fill="currentColor" />}{ts(g.start)}</div>
            </div>
          </div>
          <div className="tx-text" dir="auto">{g.text}<span className="lang">{(g.lang || '').toUpperCase()}</span></div>
        </div>
      ))}
      {edit && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 29 }} onClick={() => setEdit(null)} />
          <div className="popover" style={{ top: edit.y + 34, left: 40 }}>
            <div className="faint small" style={{ padding: '4px 8px' }}>Who is {who(edit.spk)}?</div>
            <input className="input" style={{ width: '100%', marginBottom: 4 }} placeholder="Type a name..." autoFocus value={custom}
              onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && custom.trim()) rename(edit.spk, { name: custom.trim() }); }} />
            <div style={{ maxHeight: 240, overflowY: 'auto' }}>
              {options.filter((p: any) => !custom || `${p.name} ${p.email}`.toLowerCase().includes(custom.toLowerCase())).map((p: any) => (
                <div key={p.email || p.name} className="opt" onClick={() => rename(edit.spk, p)}>
                  <span className="avatar" style={{ background: colorFor(p.name) }}>{initials(p.name)}</span>
                  <div><div>{p.name}</div>{p.email && <div className="faint small">{p.email}</div>}</div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
