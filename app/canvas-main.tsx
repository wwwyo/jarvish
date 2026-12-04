import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { Canvas } from './Canvas.tsx';

document.documentElement.dataset.window = 'view';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <Canvas />
  </StrictMode>,
);
