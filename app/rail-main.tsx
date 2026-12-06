import '@ui-sdk/core/web.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { Rail } from './Rail.tsx';

document.documentElement.dataset.window = 'rail';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');
createRoot(root).render(
  <StrictMode>
    <Rail />
  </StrictMode>,
);
