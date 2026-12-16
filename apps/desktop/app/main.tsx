import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import { followPointer } from './hover.ts';

document.documentElement.dataset.window = 'panel';

followPointer();

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
