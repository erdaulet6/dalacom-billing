import { createRoot } from 'react-dom/client';
import '@fontsource/golos-text/400.css';
import '@fontsource/golos-text/500.css';
import '@fontsource/golos-text/600.css';
import '@fontsource/golos-text/700.css';
import '@fontsource/geologica/600.css';
import '@fontsource/geologica/700.css';
import '@fontsource/geologica/800.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles.css';
import './theme-work.css';
import './workspace.css';
import './auyl.css';
import './v2.css';
import './console.css';
import './console-1412.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);

// Интро (Three.js) — отдельный модуль: грузится только когда интро показывается, системе не мешает
if (document.documentElement.classList.contains('dl-intro')) {
  import('./intro/intro.ts').then((m) => m.runIntro()).catch(() => (window as any).__dlIntro?.skip?.());
}
