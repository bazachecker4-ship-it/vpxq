import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { triggerGuardedChunkReload } from './lib/lazyPreload';

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  triggerGuardedChunkReload();
});

(window as unknown as { __nexusAppMounted?: boolean }).__nexusAppMounted = true;
createRoot(document.getElementById('root')!).render(<App />);
