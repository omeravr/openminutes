import { useRef, useState } from 'react';
import { api, useApi, useEscape } from '../api';
import Editor from '../components/Editor';
import Backlinks from '../components/Backlinks';

const EMOJI = ['📄', '📝', '📌', '🚀', '🧭', '📊', '🛠️', '🧪', '🔥', '💡', '✅', '📅', '🗂️', '🐛', '☁️', '🔐', '⚙️', '🎯', '📚', '🧠'];

export default function Page({ id }: { id: string }) {
  const { data: page } = useApi<any>(`/pages/${id}`);
  const [title0, setTitle] = useState<string | null>(null);
  const [icon0, setIcon] = useState<string | null>(null);
  const [pick, setPick] = useState(false);
  const t = useRef<any>(null);
  useEscape(() => setPick(false), pick);
  if (!page) return null;
  const title = title0 ?? page.title, icon = icon0 ?? page.icon;
  const save = (patch: any) => { clearTimeout(t.current); t.current = setTimeout(() => api(`/pages/${id}`, { method: 'PATCH', body: patch }), 300); };
  return (
    <>
      <div className="topbar"><div className="crumbs">{icon} {title || 'Untitled'}</div></div>
      <div className="page">
        <div style={{ position: 'relative' }}>
          {icon ? <span className="page-icon" onClick={() => setPick(!pick)}>{icon}</span>
            : <button className="btn ghost sm" style={{ marginTop: 40 }} onClick={() => setPick(!pick)}>☺ Add icon</button>}
          {pick && <div style={{ position: 'fixed', inset: 0, zIndex: 29 }} onClick={() => setPick(false)} />}
          {pick && (
            <div className="popover" style={{ top: icon ? 90 : 70 }}>
              <div className="row wrap" style={{ gap: 2 }}>
                {EMOJI.map((e) => <button key={e} className="icon-btn" style={{ fontSize: 22, width: 36, height: 36 }} onClick={() => { setIcon(e); setPick(false); api(`/pages/${id}`, { method: 'PATCH', body: { icon: e } }); }}>{e}</button>)}
              </div>
              {icon && <div className="opt muted" onClick={() => { setIcon(''); setPick(false); api(`/pages/${id}`, { method: 'PATCH', body: { icon: '' } }); }}>Remove</div>}
            </div>
          )}
        </div>
        <input className="page-title" aria-label="Page title" placeholder="Untitled" value={title} dir="auto" autoFocus={!page.title}
          onChange={(e) => { setTitle(e.target.value); save({ title: e.target.value }); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (document.querySelector('.bn-editor') as HTMLElement)?.focus(); } }} />
        <Editor pageId={id} initial={page.content} />
        <Backlinks kind="page" id={id} />
      </div>
    </>
  );
}
