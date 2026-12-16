import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { EvalWindow } from './EvalWindow.tsx';
import { followPointer } from './hover.ts';

followPointer();

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <EvalWindow />
  </StrictMode>,
);
