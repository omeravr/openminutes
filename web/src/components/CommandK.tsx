import { useEffect, useRef, useState } from 'react';
import { FileText, Mic, CheckSquare, Plus, Sparkles, Circle, User, BookOpen } from 'lucide-react';
import { api, navigate, hrefFor } from '../api';
import { newPage, press } from './Sidebar';

const ICON: any = { page: <FileText size={16} />, meeting: <Mic size={16} />, task: <CheckSquare size={16} />, person: <User size={16} /> };

export default function CommandK({ onClose, onAsk }: { onClose: () => void; onAsk: () => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[]>([]);
  const [sel, setSel] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  useEffect(() => {
    const t = setTimeout(() => (q.trim() ? api(`/search?q=${encodeURIComponent(q)}`).then(setHits).catch(() => setHits([])) : setHits([])), 120);
    return () => clearTimeout(t);
  }, [q]);

  const commands = [
    { label: 'New page', icon: <Plus size={16} />, run: () => newPage() },
    { label: "Today's journal", icon: <BookOpen size={16} />, run: () => navigate('#/journal') },
    { label: 'New task', icon: <CheckSquare size={16} />, run: () => { navigate('#/tasks'); setTimeout(() => (document.querySelector('.quickadd') as HTMLInputElement)?.focus(), 100); } },
    { label: 'Start recording a meeting', icon: <Circle size={16} color="var(--red)" />, run: () => api('/record/start', { method: 'POST' }) },
    { label: 'Ask AI about your workspace', icon: <Sparkles size={16} />, run: onAsk },
  ].filter((c) => !q || c.label.toLowerCase().includes(q.toLowerCase()));
  const items = [
    ...hits.map((h) => ({ label: h.title || 'Untitled', icon: ICON[h.kind], snip: h.snippet, run: () => navigate(hrefFor(h.kind, h.ref)) })),
    ...commands,
  ];
  const go = (i: number) => { items[i]?.run(); onClose(); };

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <input ref={ref} className="search" aria-label="Search" placeholder="Search people, pages, meetings, tasks…" value={q}
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            if (e.key === 'Enter') go(sel);
            if (e.key === 'Escape') onClose();
          }} />
        <div className="results">
          {items.map((it, i) => (
            <div key={i} className={`result ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} {...press(() => go(i))}>
              <span className="faint" style={{ marginTop: 2 }}>{it.icon}</span>
              <div style={{ minWidth: 0 }}>
                <div dir="auto">{it.label}</div>
                {(it as any).snip && <div className="snip" dangerouslySetInnerHTML={{ __html: snipHtml((it as any).snip) }} />}
              </div>
            </div>
          ))}
          {q && !items.length && <div className="empty">No results for "{q}"</div>}
        </div>
        <div className="foot"><span><span className="kbd">↑</span> <span className="kbd">↓</span> to move</span><span><span className="kbd">↵</span> to open</span><span><span className="kbd">esc</span> to close</span></div>
      </div>
    </div>
  );
}
export const snipHtml = (s: string) => escape(s).replace(/\u0002/g, '<mark>').replace(/\u0003/g, '</mark>');
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
