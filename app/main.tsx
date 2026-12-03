import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';

// The panel's window is see-through; styles.css draws only the notch or a sheet on it.
document.documentElement.dataset.window = 'panel';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
