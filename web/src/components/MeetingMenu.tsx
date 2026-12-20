import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api, navigate } from '../api';
import { toast } from '../App';

type Menu = { x: number; y: number; id: string; sure: boolean } | null;
let show: (m: Menu) => void = () => {};

// onContextMenu handler for any meeting row
export const meetingMenu = (id: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  show({ x: e.clientX, y: e.clientY, id, sure: false });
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
  return (
    <div className="popover" role="menu" style={{ position: 'fixed', left: Math.min(m.x, innerWidth - 250), top: Math.min(m.y, innerHeight - 60), width: 240 }} onClick={(e) => e.stopPropagation()}>
      {m.sure
        ? <div className="opt" role="menuitem" style={{ color: 'var(--red)' }} onClick={del}><Trash2 size={14} />Delete meeting and recording</div>
        : <div className="opt" role="menuitem" onClick={() => setM({ ...m, sure: true })}><Trash2 size={14} />Delete meeting...</div>}
    </div>
  );
}
