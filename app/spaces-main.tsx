import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { followPointer } from './hover.ts';
import { Spaces } from './Spaces.tsx';

document.documentElement.dataset.window = 'spaces';

followPointer();

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <Spaces />
  </StrictMode>,
);
