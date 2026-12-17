import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useCreateBlockNote, SuggestionMenuController, type DefaultReactSuggestionItem } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import { FileText, Mic, User, CheckSquare, Plus } from 'lucide-react';
import { api, hrefFor, followLink } from '../api';

const KIND_ICON: Record<string, any> = { page: <FileText size={16} />, meeting: <Mic size={16} />, person: <User size={16} />, task: <CheckSquare size={16} /> };

// Block editor bound to a page; saves 600 ms after the last keystroke. [[ opens a link picker over pages, meetings, people and tasks.
export default function Editor({ pageId, initial, onSaved }: { pageId: string; initial: any[]; onSaved?: () => void }) {
  const dark = useSyncExternalStore((cb) => { const q = matchMedia('(prefers-color-scheme: dark)'); q.addEventListener('change', cb); return () => q.removeEventListener('change', cb); }, () => matchMedia('(prefers-color-scheme: dark)').matches);
  const editor = useCreateBlockNote({ initialContent: initial?.length ? initial : undefined });
  const timer = useRef<any>(null);
  const pending = useRef<any[] | null>(null);
  const flush = () => {
    if (!pending.current) return;
    const content = pending.current;
    pending.current = null;
    api(`/pages/${pageId}`, { method: 'PATCH', body: { content } }).then(onSaved).catch(() => {});
  };
  useEffect(() => () => { clearTimeout(timer.current); flush(); }, []);
  const link = (title: string, href: string) => editor.insertInlineContent([{ type: 'link', href, content: title }, ' ']);
  const getItems = async (q: string): Promise<DefaultReactSuggestionItem[]> => {
    const hits = await api<any[]>(`/links/suggest?q=${encodeURIComponent(q)}`).catch(() => []);
    const items: DefaultReactSuggestionItem[] = hits.map((h) => ({ title: h.title, subtext: h.sub, icon: KIND_ICON[h.kind], onItemClick: () => link(h.title, hrefFor(h.kind, h.id)) }));
    const name = q.replace(/\]+$/, '').trim();
    // an unknown [[Name]] becomes a link that creates the page when clicked
    if (name && !hits.some((h) => h.title.toLowerCase() === name.toLowerCase()))
      items.push({ title: `New page "${name}"`, subtext: 'Created when you open the link', icon: <Plus size={16} />, onItemClick: () => link(name, `#/wiki/${encodeURIComponent(name)}`) });
    return items;
  };
  return (
    <div className="editor-wrap" onClickCapture={(e) => {
      const href = (e.target as HTMLElement).closest('a')?.getAttribute('href');
      if (href?.startsWith('#/')) { e.preventDefault(); e.stopPropagation(); followLink(href).catch(() => {}); }
    }}>
      <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} onChange={() => {
        pending.current = editor.document;
        clearTimeout(timer.current);
        timer.current = setTimeout(flush, 600);
      }}>
        <SuggestionMenuController triggerCharacter="[[" getItems={getItems} />
      </BlockNoteView>
    </div>
  );
}
