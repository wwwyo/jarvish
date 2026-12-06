import '@ui-sdk/core/web.css';
import { createAgent } from '@ui-sdk/core/agent';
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

import { FRAME, type FrameWork } from './visual-frame.ts';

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

let works: FrameWork[] = [];
const watchers = new Set<(works: FrameWork[]) => void>();

function onWorks(watch: (works: FrameWork[]) => void): () => void {
  watchers.add(watch);
  watch(works);
  return () => void watchers.delete(watch);
}

function useWorks(id?: string): FrameWork[] {
  const [shown, setShown] = React.useState(works);
  React.useEffect(() => onWorks(setShown), []);
  return id === undefined ? shown : shown.filter((work) => work.id === id);
}

const jarvis = {
  say: (text: string) => parent.postMessage({ [FRAME.say]: String(text) }, '*'),
  works: () => works,
  onWorks,
  useWorks,
};

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const given = (event.data as Record<string, unknown> | null)?.[FRAME.works];
  if (!Array.isArray(given)) return;
  works = given as FrameWork[];
  for (const watch of watchers) watch(works);
});

Object.assign(globalThis, { React, ReactDOM, UI, html: htm.bind(React.createElement), render, jarvis });

const agent = createAgent({ allow: (step) => !step.confirm, timeout: 10_000 });
const MAX_CHANGES = 50;

function plain(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as unknown;
  } catch {
    return null;
  }
}

async function run(method: unknown, input: unknown): Promise<unknown> {
  const given = (input && typeof input === 'object' ? input : {}) as never;
  if (method === 'snapshot') return agent.snapshot();
  if (method === 'query') return await agent.query(given);
  if (method === 'act') return await agent.act(given);
  throw new Error(`unknown method ${String(method)}`);
}

addEventListener('message', async (event) => {
  if (event.source !== parent) return;
  const call = (event.data as { jarvisAgentCall?: { id?: unknown; method?: unknown; input?: unknown } } | null)
    ?.jarvisAgentCall;
  if (!call || typeof call.id !== 'string') return;
  let reply: { id: string; result?: unknown; error?: string };
  try {
    reply = { id: call.id, result: plain(await run(call.method, call.input)) };
  } catch (error) {
    reply = { id: call.id, error: error instanceof Error ? error.message : String(error) };
  }
  parent.postMessage({ jarvisAgentResult: reply }, '*');
});

let changes: unknown[] = [];
agent.subscribe((change) => {
  if (change.source === 'agent') return;
  if (changes.length === 0) {
    setTimeout(() => {
      parent.postMessage({ jarvisAgentChanges: changes.slice(-MAX_CHANGES) }, '*');
      changes = [];
    }, 300);
  }
  changes.push(plain(change));
});
