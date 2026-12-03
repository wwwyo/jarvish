// Loaded into every visual's sandboxed frame, before the visual's own scripts: React, htm (JSX without a
// compiler) and UI SDK's components, all optional, and UI SDK's agent, through which Jarvis reads and works
// the visual's components (the app passes its calls in and the answers out, wrapper/visuals.ts). Built as one
// classic script (bun run app:build).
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

// Made before the visual renders, so it hears its components as they are made. A component the visual marks
// as the owner's to change (data-agent-confirm) is never changed by Jarvis: there is nobody here to ask.
const agent = createAgent({ allow: (step) => !step.confirm, timeout: 10_000 });
const MAX_CHANGES = 50;

/** What crosses to the app is plain data: no functions, elements or cycles. */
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

// What changes other than by Jarvis's own steps goes to the app in small batches: the owner's drags, picks and
// keys, with their source, and changes the visual's own code makes ("programmatic").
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
