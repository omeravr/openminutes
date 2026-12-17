import { useEffect, useRef, useState } from 'react';
import { Sparkles, X, ArrowUp } from 'lucide-react';
import { api } from '../api';
import { press } from './Sidebar';

const SUGGESTIONS = ['What did I commit to this week?', 'Summarize my last meeting', 'Which tasks are overdue?', 'What was decided about the EKS upgrade?'];

export default function AskPanel({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [chat, setChat] = useState<{ q: string; a?: string; err?: string }[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const send = async (question = q) => {
    if (!question.trim()) return;
    setQ('');
    const i = chat.length;
    setChat((c) => [...c, { q: question }]);
    try {
      const { answer } = await api('/ask', { body: { question } });
      setChat((c) => c.map((x, j) => (j === i ? { ...x, a: answer } : x)));
    } catch (e: any) {
      setChat((c) => c.map((x, j) => (j === i ? { ...x, err: e.message } : x)));
    }
  };
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <div className="drawer" style={{ display: 'flex', flexDirection: 'column', paddingTop: 28 }}>
        <div className="row" style={{ marginBottom: 16 }}>
          <Sparkles size={18} /><b>Ask AI</b><span className="faint small">meetings, tasks and pages</span>
          <span className="spacer" /><span className="kbd">esc</span><button className="icon-btn" title="Close (Esc)" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {!chat.length && (
            <div>
              <p className="muted">Ask anything about what was said in your meetings or what's on your plate.</p>
              {SUGGESTIONS.map((s) => <div key={s} className="list-item" {...press(() => send(s))}><Sparkles size={14} color="var(--icon)" />{s}</div>)}
            </div>
          )}
          {chat.map((c, i) => (
            <div key={i} style={{ marginBottom: 22 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }} dir="auto">{c.q}</div>
              {c.a ? <div className="ask-answer" dir="auto">{c.a.split(/\*\*(.+?)\*\*/g).map((s, j) => (j % 2 ? <b key={j}>{s}</b> : s))}</div> : c.err ? <div className="callout red">{c.err}</div> : <span className="typing"><i /><i /><i /></span>}
            </div>
          ))}
        </div>
        <div style={{ position: 'relative' }}>
          <textarea ref={ref} className="quickadd" aria-label="Ask a question" rows={2} placeholder="Ask a question…" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} style={{ resize: 'none', paddingRight: 44 }} dir="auto" />
          <button className="btn primary sm" title="Send" aria-label="Send" style={{ position: 'absolute', right: 8, bottom: 12 }} onClick={() => send()}><ArrowUp size={14} /></button>
        </div>
      </div>
    </>
  );
}
