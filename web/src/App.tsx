import { useEffect, useState } from 'react';
import { useRoute, useEvent, useApi, navigate } from './api';
import Sidebar from './components/Sidebar';
import CommandK from './components/CommandK';
import AskPanel from './components/AskPanel';
import QuickCapture from './components/QuickCapture';
import MeetingMenu from './components/MeetingMenu';
import { People, Person } from './views/People';
import Journal from './views/Journal';
import Graph from './views/Graph';
import Home from './views/Home';
import Meetings from './views/Meetings';
import Tasks from './views/Tasks';
import Page from './views/Page';
import CalendarView from './views/Calendar';
import Settings from './views/Settings';
import Setup from './views/Setup';

export default function App() {
  const { view, id, tab } = useRoute();
  const [cmdk, setCmdk] = useState(false);
  const [ask, setAsk] = useState(false);
  const [capture, setCapture] = useState(false);
  const { data: settings, setData: setSettings } = useApi<any>('/settings');
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); setCmdk((v) => !v); }
      if ((e.metaKey || e.ctrlKey) && e.key === 'j') { e.preventDefault(); setAsk((v) => !v); }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); setCapture((v) => !v); }
      if (e.key === 'Escape') { setCmdk(false); setAsk(false); setCapture(false); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const toast = (text: string) => {
    const t = { id: Math.random(), text };
    setToasts((x) => [...x, t]);
    setTimeout(() => setToasts((x) => x.filter((y) => y !== t)), 3500);
  };
  useEvent('toast', (d) => toast(d.text));
  useEffect(() => { (window as any).toast = toast; }, []);

  if (view === 'setup' || settings?.setupDone === false)
    return <Setup canClose={settings.setupDone !== false} onClose={() => navigate('#/settings', true)} onDone={() => { setSettings({ ...settings, setupDone: true }); navigate('#/home', true); }} />;

  const body = (() => {
    switch (view) {
      case 'meetings': case 'meeting': return <Meetings id={view === 'meeting' ? id : undefined} tab={tab} />;
      case 'tasks': return <Tasks openId={id} />;
      case 'page': return id?.startsWith('journal-') ? <Journal date={id.slice(8)} key={id} /> : <Page id={id} key={id} />;
      case 'journal': return <Journal date={id} key={id || 'today'} />;
      case 'people': return <People />;
      case 'person': return <Person name={decodeURIComponent(id || '')} key={id} />;
      case 'graph': return <Graph />;
      case 'calendar': return <CalendarView />;
      case 'settings': return <Settings />;
      default: return <Home onAsk={() => setAsk(true)} />;
    }
  })();

  return (
    <div className="app">
      <Sidebar view={view} id={id} tab={tab} onSearch={() => setCmdk(true)} onAsk={() => setAsk(true)} />
      <main className="main">{body}</main>
      {cmdk && <CommandK onClose={() => setCmdk(false)} onAsk={() => { setCmdk(false); setAsk(true); }} />}
      {ask && <AskPanel onClose={() => setAsk(false)} />}
      {capture && <QuickCapture onClose={() => setCapture(false)} />}
      <MeetingMenu />
      <div className="toasts">{toasts.map((t) => <div className="toast" key={t.id} dir="auto">{t.text}</div>)}</div>
    </div>
  );
}

export const toast = (t: string) => (window as any).toast?.(t);
