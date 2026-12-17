import { FileText, Mic, User, CheckSquare } from 'lucide-react';
import { useApi, navigate, hrefFor } from '../api';
import { press } from './Sidebar';
import { snipHtml } from './CommandK';

export const KIND_ICON: Record<string, any> = { page: <FileText size={15} />, meeting: <Mic size={15} />, person: <User size={15} />, task: <CheckSquare size={15} /> };
type B = { linked: { kind: string; id: string; title: string }[]; mentions: { kind: string; id: string; title: string; snippet: string }[] };

// "Linked from" ([[links]] here) and "Mentioned in" (the title appears unlinked) under a page, meeting or person
export default function Backlinks({ kind, id, data }: { kind: string; id: string; data?: B }) {
  const { data: fetched } = useApi<B>(data ? null : `/backlinks/${kind}/${encodeURIComponent(id)}`, ['pages']);
  const b = data || fetched;
  if (!b) return null;
  return (
    <div className="backlinks">
      <div className="peek-h">Linked from <span className="faint">{b.linked.length || ''}</span></div>
      {b.linked.map((l) => (
        <div key={l.kind + l.id} className="bl-item" {...press(() => navigate(hrefFor(l.kind, l.id)))}>
          <span className="faint">{KIND_ICON[l.kind]}</span><span dir="auto">{l.title || 'Untitled'}</span>
        </div>
      ))}
      {!b.linked.length && <div className="faint small bl-none">Nothing links here yet. Type [[ in a page or in meeting notes to link it.</div>}
      {!!b.mentions.length && <>
        <div className="peek-h" style={{ marginTop: 14 }}>Mentioned in <span className="faint">{b.mentions.length}</span></div>
        {b.mentions.map((l) => (
          <div key={l.kind + l.id} className="bl-item" {...press(() => navigate(hrefFor(l.kind, l.id)))}>
            <span className="faint">{KIND_ICON[l.kind]}</span>
            <div style={{ minWidth: 0 }}><div dir="auto">{l.title || 'Untitled'}</div>{l.snippet?.trim() && <div className="snip" dir="auto" dangerouslySetInnerHTML={{ __html: snipHtml(l.snippet) }} />}</div>
          </div>
        ))}
      </>}
    </div>
  );
}
