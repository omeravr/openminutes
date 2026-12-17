import { useEffect, useRef, useState } from 'react';
import { BookOpen, Loader2 } from 'lucide-react';
import { api } from '../api';

// ⌘⇧N: jot a line into today's journal without leaving what you are doing
export default function QuickCapture({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const save = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setErr('');
    try {
      await api('/journal/append', { body: { text } });
      window.dispatchEvent(new Event('om-journal'));
      onClose();
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal capture" onMouseDown={(e) => e.stopPropagation()}>
        <div className="capture-h"><BookOpen size={14} />Add to today's journal</div>
        <textarea ref={ref} aria-label="Note for today's journal" placeholder="Jot a note. [[Name]] links a page, meeting or person." value={text} dir="auto" rows={4}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
            if (e.key === 'Escape') onClose();
          }} />
        {err && <div className="setup-err" style={{ margin: '0 14px 8px' }}>{err}</div>}
        <div className="foot"><span><span className="kbd">↵</span> to save</span><span><span className="kbd">⇧</span> <span className="kbd">↵</span> new line</span><span><span className="kbd">esc</span> to close</span>{busy && <Loader2 size={12} className="spin" />}</div>
      </div>
    </div>
  );
}
