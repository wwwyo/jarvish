import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ContextWindow } from './ContextWindow.tsx';

// On glass, as the settings window (src-tauri/src/views.rs).
document.documentElement.dataset.window = 'context';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <ContextWindow />
  </StrictMode>,
);
