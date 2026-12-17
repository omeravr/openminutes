import { useEffect, useMemo, useState } from 'react';
import { navigate, useApi, hrefFor } from '../api';

type N = { id: string; kind: string; ref: string; title: string; x: number; y: number; vx: number; vy: number; deg: number };
const COLOR: Record<string, string> = { page: 'var(--blue)', meeting: 'var(--orange)', person: 'var(--green)' };
const TICKS = 300;

// Small force simulation: every pair repels, links pull to a rest length, a weak pull keeps it centred.
function step(nodes: N[], edges: [N, N][], alpha: number) {
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j], dx = a.x - b.x, dy = a.y - b.y, d2 = Math.max(dx * dx + dy * dy, 25);
    const f = (5000 / d2) * alpha;
    a.vx += dx * f / Math.sqrt(d2); a.vy += dy * f / Math.sqrt(d2); b.vx -= dx * f / Math.sqrt(d2); b.vy -= dy * f / Math.sqrt(d2);
  }
  for (const [a, b] of edges) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.max(Math.hypot(dx, dy), 1), f = ((d - 90) / d) * 0.08 * alpha;
    a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
  }
  for (const n of nodes) { n.vx -= n.x * 0.004 * alpha; n.vy -= n.y * 0.004 * alpha; n.vx *= 0.6; n.vy *= 0.6; n.x += n.vx; n.y += n.vy; }
}

export default function Graph() {
  const { data } = useApi<{ nodes: any[]; edges: { source: string; target: string }[] }>('/graph');
  const [kinds, setKinds] = useState<Record<string, boolean>>({ page: true, meeting: true, person: true });
  const [, setTick] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const sim = useMemo(() => {
    if (!data) return null;
    const nodes: N[] = data.nodes.filter((n) => kinds[n.kind]).map((n, i) => ({ ...n, x: Math.cos(i * 2.4) * 30 * Math.sqrt(i + 1), y: Math.sin(i * 2.4) * 30 * Math.sqrt(i + 1), vx: 0, vy: 0, deg: 0 }));
    const by = new Map(nodes.map((n) => [n.id, n]));
    const edges = data.edges.map((e) => [by.get(e.source), by.get(e.target)] as [N, N]).filter(([a, b]) => a && b);
    for (const [a, b] of edges) { a.deg++; b.deg++; }
    return { nodes, edges, t: 0 };
  }, [data, kinds]);
  useEffect(() => {
    if (!sim) return;
    let raf = 0;
    const run = () => {
      for (let k = 0; k < 4 && sim.t < TICKS; k++, sim.t++) step(sim.nodes, sim.edges, 1 - sim.t / TICKS);
      setTick(sim.t);
      if (sim.t < TICKS) raf = requestAnimationFrame(run);
    };
    raf = requestAnimationFrame(run);
    return () => cancelAnimationFrame(raf);
  }, [sim]);
  if (!sim) return null;
  const xs = sim.nodes.map((n) => n.x), ys = sim.nodes.map((n) => n.y);
  // fit the layout, but never zoom in past 1:1 so small graphs keep readable labels
  const pad = 60, minX = Math.min(...xs, 0), minY = Math.min(...ys, 0), w = Math.max(Math.max(...xs, 0) - minX + 2 * pad, 1100), h = Math.max(Math.max(...ys, 0) - minY + 2 * pad, 800);
  const x0 = (minX + Math.max(...xs, 0)) / 2 - w / 2, y0 = (minY + Math.max(...ys, 0)) / 2 - h / 2;
  const near = new Set(hover ? sim.edges.flatMap(([a, b]) => (a.id === hover ? [b.id] : b.id === hover ? [a.id] : [])) : []);
  const r = (n: N) => 4 + Math.min(10, Math.sqrt(n.deg) * 2);
  const label = (n: N) => n.id === hover || near.has(n.id) || sim.nodes.length < 50 || n.deg >= 3;
  return (
    <>
      <div className="topbar"><div className="crumbs">Graph</div>
        {Object.keys(kinds).map((k) => (
          <label key={k} className={`pill ${kinds[k] ? 'gray' : ''} graph-key`}>
            <input type="checkbox" hidden checked={kinds[k]} onChange={(e) => setKinds({ ...kinds, [k]: e.target.checked })} />
            <span className="dot" style={{ background: COLOR[k], opacity: kinds[k] ? 1 : 0.35 }} />{k === 'person' ? 'People' : `${k[0].toUpperCase()}${k.slice(1)}s`}
          </label>
        ))}
      </div>
      <div className="graph">
        {!sim.nodes.length && <div className="empty">Nothing to show yet. Pages, meetings and people appear here, joined by [[links]] and attendance.</div>}
        <svg viewBox={`${x0} ${y0} ${w} ${h}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Graph of pages, meetings and people">
          {sim.edges.map(([a, b], i) => <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={hover && (a.id === hover || b.id === hover) ? 'on' : ''} />)}
          {sim.nodes.map((n) => (
            <g key={n.id} transform={`translate(${n.x},${n.y})`} className={`gnode ${hover && n.id !== hover && !near.has(n.id) ? 'dim' : ''}`}
              onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onClick={() => navigate(hrefFor(n.kind, n.ref))}>
              <circle r={r(n)} style={{ fill: COLOR[n.kind] }}><title>{n.title}</title></circle>
              {label(n) && <text y={r(n) + 11} textAnchor="middle">{n.title.length > 28 ? `${n.title.slice(0, 27)}…` : n.title}</text>}
            </g>
          ))}
        </svg>
      </div>
    </>
  );
}
