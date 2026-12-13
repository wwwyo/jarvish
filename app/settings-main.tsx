import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { followPointer } from './hover.ts';
import { Settings } from './Settings.tsx';

document.documentElement.dataset.window = 'settings';

followPointer();

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <Settings />
  </StrictMode>,
);
