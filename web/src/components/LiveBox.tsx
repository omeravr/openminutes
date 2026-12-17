import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, navigate, useEvent } from '../api';

const ts = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Rough live transcript while recording; the full pipeline replaces it after the call.
// full: flows in the page (meeting Transcript tab) and keeps the page scrolled to the end.
export default function LiveBox({ meetingId, link = false, full = false, paused = false }: { meetingId: string; me?: string; link?: boolean; full?: boolean; paused?: boolean }) {
  const [lines, setLines] = useState<any[]>([]);
  useEffect(() => { api<any[]>(`/meetings/${meetingId}/live`).then(setLines).catch(() => {}); }, [meetingId]);
  useEvent('live', (u) => { if (u.id === meetingId) setLines((l) => [...l, u.line]); });
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // follow new lines only while the reader is already at the bottom
  const scroller = () => (full ? box.current?.closest('.split-detail, .main') : box.current) as HTMLElement | null;
  useEffect(() => {
    const el = scroller();
    if (!el) return;
    const f = () => { stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };
    el.addEventListener('scroll', f);
    return () => el.removeEventListener('scroll', f);
  }, [full]);
  useLayoutEffect(() => { const el = scroller(); if (el && stick.current) el.scrollTop = el.scrollHeight; }, [lines.length]);
  return (
    <div className={`live-box ${full ? 'full' : ''}`} ref={box}>
      <div className="live-head faint small">
        {!paused && <span className="pulse" style={{ width: 7, height: 7 }} />}
        <span>{paused ? 'Paused' : 'Live transcript'} - rough preview, replaced by the full transcript with speaker names after the call</span>
        {link && <><span className="spacer" /><a className="btn ghost sm" onClick={() => navigate(`#/meeting/${meetingId}`)}>Open meeting</a></>}
      </div>
      {lines.map((l, i) => (
        <div key={i} className="live-line">
          <span className="ts">{ts(l.start)}</span>
          <span className={`who ${l.channel === 'mic' ? 'me' : 'call'}`}>{l.channel === 'mic' ? 'Me' : 'Call'}</span>
          <span className="tx" dir="auto">{l.text}</span>
        </div>
      ))}
      {!paused && <div className="live-line"><span /><span /><span>{lines.length ? <span className="typing"><i /><i /><i /></span> : <span className="faint">Listening... first lines appear after a few seconds of speech.</span>}</span></div>}
    </div>
  );
}
