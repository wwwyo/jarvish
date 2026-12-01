// Loaded into every visual's sandboxed frame, before the visual's own scripts: React, htm (JSX without a
// compiler) and UI SDK's components, all optional. Built as one classic script (pnpm app:build).
import '@ui-sdk/core/web.css';
import * as accordion from '@ui-sdk/react/accordion';
import * as avatar from '@ui-sdk/react/avatar';
import * as button from '@ui-sdk/react/button';
import * as carousel from '@ui-sdk/react/carousel';
import * as checkbox from '@ui-sdk/react/checkbox';
import * as collapsible from '@ui-sdk/react/collapsible';
import * as listbox from '@ui-sdk/react/listbox';
import * as meter from '@ui-sdk/react/meter';
import * as popover from '@ui-sdk/react/popover';
import * as progress from '@ui-sdk/react/progress';
import * as radio from '@ui-sdk/react/radio';
import * as rating from '@ui-sdk/react/rating';
import * as scrollArea from '@ui-sdk/react/scroll-area';
import * as segmentedControl from '@ui-sdk/react/segmented-control';
import * as select from '@ui-sdk/react/select';
import * as separator from '@ui-sdk/react/separator';
import * as slider from '@ui-sdk/react/slider';
import * as switchParts from '@ui-sdk/react/switch';
import * as tabs from '@ui-sdk/react/tabs';
import * as timeline from '@ui-sdk/react/timeline';
import * as toggle from '@ui-sdk/react/toggle';
import * as tooltip from '@ui-sdk/react/tooltip';
import htm from 'htm';
import * as React from 'react';
import * as ReactDOM from 'react-dom/client';

const UI = {
  ...accordion,
  ...avatar,
  ...button,
  ...carousel,
  ...checkbox,
  ...collapsible,
  ...listbox,
  ...meter,
  ...popover,
  ...progress,
  ...radio,
  ...rating,
  ...scrollArea,
  ...segmentedControl,
  ...select,
  ...separator,
  ...slider,
  ...switchParts,
  ...tabs,
  ...timeline,
  ...toggle,
  ...tooltip,
};

let root: ReactDOM.Root | null = null;

/** Draws a React element into #root (made if the visual has none). */
function render(element: React.ReactNode): void {
  let host = document.getElementById('root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'root';
    document.body.append(host);
  }
  root ??= ReactDOM.createRoot(host);
  root.render(element);
}

Object.assign(globalThis, { React, ReactDOM, UI, html: htm.bind(React.createElement), render });
