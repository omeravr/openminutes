import { useCallback, useEffect, useRef, useState } from 'react';

export async function api<T = any>(path: string, opts: { method?: string; body?: any; raw?: BodyInit; headers?: Record<string, string> } = {}): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: opts.method || (opts.body || opts.raw ? 'POST' : 'GET'),
    headers: opts.raw ? opts.headers : opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.raw ?? (opts.body ? JSON.stringify(opts.body) : undefined),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// one shared EventSource for live updates (recording status, meeting progress, tasks)
type Handler = (data: any) => void;
const listeners: Record<string, Set<Handler>> = {};
let es: EventSource | null = null;
function ensureStream() {
  if (es) return;
  es = new EventSource('/api/stream');
  for (const t of ['status', 'meeting', 'tasks', 'pages', 'toast', 'live', 'setup', 'update', 'jobs'])
    es.addEventListener(t, (e: MessageEvent) => listeners[t]?.forEach((h) => h(JSON.parse(e.data))));
  es.onerror = () => { es?.close(); es = null; setTimeout(ensureStream, 2000); };
}
export function useEvent(type: string, handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    ensureStream();
    const h = (d: any) => ref.current(d);
    (listeners[type] ||= new Set()).add(h);
    return () => { listeners[type].delete(h); };
  }, [type]);
}

// fetch + refetch when any of the given stream events fire
export function useApi<T = any>(path: string | null, events: string[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!path) return;
    api<T>(path).then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message));
  }, [path]);
  useEffect(load, [load]);
  for (const ev of ['status', 'meeting', 'tasks', 'pages']) useEvent(ev, () => { if (events.includes(ev)) load(); });
  return { data, setData, error, reload: load };
}

// calls fn on Escape while active
export function useEscape(fn: () => void, active = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') ref.current(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [active]);
}

export function navigate(hash: string, replace = false) { if (replace) window.location.replace(hash); else window.location.hash = hash; }

// Remembered open/closed state for sidebar sections and rows
export function useStored<T>(key: string, init: T) {
  const [v, setV] = useState<T>(() => { try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : init; } catch { return init; } });
  const set = (x: T) => { setV(x); localStorage.setItem(key, JSON.stringify(x)); };
  return [v, set] as const;
}

// A key that clears itself after ms: inline "Copied"/"Added" flags and two-step inline confirms (no toasts, no window.confirm)
export function useFlash(ms = 1600) {
  const [on, setOn] = useState<string | null>(null);
  useEffect(() => { if (!on) return; const t = setTimeout(() => setOn(null), ms); return () => clearTimeout(t); }, [on]);
  return [on, setOn] as const;
}

// Today / Yesterday / Earlier this week / Older
export const ageGroup = (iso: string) => {
  const d = new Date(new Date(iso).toDateString()).getTime(), t = new Date(new Date().toDateString()).getTime();
  const days = Math.round((t - d) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const monday = t - ((new Date().getDay() + 6) % 7) * 86400000;
  return d >= monday ? 'Earlier this week' : 'Older';
};

export function useRoute() {
  const [hash, setHash] = useState(window.location.hash || '#/home');
  useEffect(() => {
    const f = () => setHash(window.location.hash || '#/home');
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  const [path, qs = ''] = hash.split('?');
  const [, view, id] = path.split('/');
  return { view: view || 'home', id, tab: new URLSearchParams(qs).get('tab') || undefined };
}

export const fmtTime = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
export const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
export const fmtDur = (a?: string, b?: string) => {
  if (!a || !b) return '';
  const m = Math.round((Date.parse(b) - Date.parse(a)) / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
};
export const dayLabel = (iso: string) => {
  const d = new Date(iso), t = new Date();
  const diff = Math.round((new Date(d.toDateString()).getTime() - new Date(t.toDateString()).getTime()) / 86400000);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : fmtDate(iso);
};
export const initials = (n = '') => n.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]?.toUpperCase()).join('');
export const COLORS = ['#e16259', '#d9730d', '#cb912f', '#448361', '#337ea9', '#9065b0', '#c14c8a', '#787774'];
export const colorFor = (s = '') => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
// local YYYY-MM-DD, plus n days (toISOString is UTC and lags a day after local midnight east of UTC)
export const todayIso = (n = 0) => { const d = new Date(Date.now() + n * 86400e3); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

// Action items grouped by owner: "For me" first, then each other person in order of appearance, then "Unassigned"
export function byOwner<T extends { owner?: string }>(items: T[], myName = ''): [string, T[]][] {
  const me = myName.trim().toLowerCase(), first = me.split(/\s+/)[0];
  const isMe = (o: string) => o === 'me' || (!!first && (o === me || o.split(/\s+/)[0] === first));
  const g = new Map<string, T[]>([['For me', []]]);
  for (const a of items) {
    const o = (a.owner || '').trim(), k = !o ? 'Unassigned' : isMe(o.toLowerCase()) ? 'For me' : o;
    g.set(k, [...(g.get(k) || []), a]);
  }
  const un = g.get('Unassigned'); g.delete('Unassigned'); if (un) g.set('Unassigned', un);
  return [...g].filter(([, v]) => v.length);
}

// In-app address of a linked thing (journal pages are pages with id journal-YYYY-MM-DD)
export const hrefFor = (kind: string, id: string) =>
  kind === 'person' ? `#/person/${encodeURIComponent(id)}` : kind === 'task' ? `#/tasks/${id}` : kind === 'meeting' ? `#/meeting/${id}`
    : id.startsWith('journal-') ? `#/journal/${id.slice(8)}` : `#/page/${id}`;

// Follow an in-app link; #/wiki/<Name> opens what the name points at, or creates a page with that title
export async function followLink(href: string) {
  const w = /^#\/wiki\/(.+)/.exec(href);
  if (!w) return navigate(href);
  const r = await api('/links/resolve', { body: { name: decodeURIComponent(w[1]) } });
  navigate(hrefFor(r.kind, r.id));
}
