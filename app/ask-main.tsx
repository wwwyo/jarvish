import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { AskWindow } from './AskWindow.tsx';

// The question's window is see-through; styles.css draws only the card on it.
document.documentElement.dataset.window = 'ask';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <AskWindow />
  </StrictMode>,
);
