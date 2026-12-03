import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { Settings } from './Settings.tsx';

// The window is see-through: macOS draws the desktop behind it as glass (tauri.conf.json, windowEffects).
document.documentElement.dataset.window = 'settings';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <Settings />
  </StrictMode>,
);
