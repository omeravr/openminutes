import { useEffect, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { api, navigate } from '../api';
import { toast } from '../App';

type Menu = { x: number; y: number; id: string; title: string; sure: boolean; renaming?: boolean } | null;
let show: (m: Menu) => void = () => {};

// onContextMenu handler for any meeting row
export const meetingMenu = (id: string, title = '') => (e: React.MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  show({ x: e.clientX, y: e.clientY, id, title, sure: false });
};

export default function MeetingMenu() {
  const [m, setM] = useState<Menu>(null);
  show = setM;
  useEffect(() => {
    if (!m) return;
    const close = () => setM(null);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', esc); };
  }, [m]);
  if (!m) return null;
  const del = () => {
    setM(null);
    api(`/meetings/${m.id}`, { method: 'DELETE' })
      .then(() => { if (location.hash.includes(m.id)) navigate('#/meetings'); })
      .catch((e) => toast(e.message));
  };
  const rename = (title: string) => {
    setM(null);
    if (title.trim() && title.trim() !== m.title) api(`/meetings/${m.id}`, { method: 'PATCH', body: { title: title.trim() } }).catch((e) => toast(e.message));
  };
  return (
    <div className="popover" role="menu" style={{ position: 'fixed', left: Math.min(m.x, innerWidth - 250), top: Math.min(m.y, innerHeight - 100), width: 240 }} onClick={(e) => e.stopPropagation()}>
      {m.renaming
        ? <input className="input" autoFocus defaultValue={m.title} aria-label="Meeting name" style={{ width: '100%' }} onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') rename(e.currentTarget.value); if (e.key === 'Escape') setM(null); }} />
        : <div className="opt" role="menuitem" onClick={() => setM({ ...m, renaming: true })}><Pencil size={14} />Rename...</div>}
      {!m.renaming && (m.sure
        ? <div className="opt" role="menuitem" style={{ color: 'var(--red)' }} onClick={del}><Trash2 size={14} />Delete meeting and recording</div>
        : <div className="opt" role="menuitem" onClick={() => setM({ ...m, sure: true })}><Trash2 size={14} />Delete meeting...</div>)}
    </div>
  );
}
