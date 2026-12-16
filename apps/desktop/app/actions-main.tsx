import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { Actions } from './Actions.tsx';
import { followPointer } from './hover.ts';

document.documentElement.dataset.window = 'actions';

followPointer();

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <Actions />
  </StrictMode>,
);
