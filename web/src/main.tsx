import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { loadServerInfo } from '@/lib/server-info';
import { refreshRepos } from '@/lib/repos';
import { App } from './App';
import { startUpdates } from './features/shell/updates';
import './index.css';

// A GitHub picture drawn as HTML (in the diff's threads) that does not load
// gives way to the first letter of the login.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.matches('img.gh-avatar')) return;
  const span = document.createElement('span');
  span.className = 'gh-avatar letter';
  span.style.cssText = img.style.cssText;
  span.textContent = decodeURIComponent(img.dataset.login || '?').replace(/^app\//, '').charAt(0);
  img.replaceWith(span);
}, true);

loadServerInfo();
refreshRepos();
startUpdates();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
