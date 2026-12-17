import { createRoot } from 'react-dom/client';
import '@blocknote/core/fonts/inter.css';
import '@mantine/core/styles.css';
import '@blocknote/mantine/style.css';
import { MantineProvider } from '@mantine/core';
import './styles.css';
import App from './App';

// Native window drag: top strip (title bar height) minus interactive controls
document.addEventListener('mousedown', (e) => {
  const el = e.target as HTMLElement;
  const native = (window as any).webkit?.messageHandlers?.window;
  if (!native || e.button !== 0 || e.clientY > 44 || el.closest('button,a,input,select,textarea,[contenteditable="true"],[role="button"]')) return;
  native.postMessage(e.detail === 2 ? 'zoom' : 'drag');
});

createRoot(document.getElementById('root')!).render(
  <MantineProvider defaultColorScheme="auto">
    <App />
  </MantineProvider>,
);
