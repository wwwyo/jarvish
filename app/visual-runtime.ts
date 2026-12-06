import '@ui-sdk/core/web.css';
import { createAgent } from '@ui-sdk/web/agent';
import '@ui-sdk/web/accordion';
import '@ui-sdk/web/avatar';
import '@ui-sdk/web/button';
import '@ui-sdk/web/carousel';
import '@ui-sdk/web/checkbox';
import '@ui-sdk/web/collapsible';
import '@ui-sdk/web/field';
import '@ui-sdk/web/listbox';
import '@ui-sdk/web/meter';
import '@ui-sdk/web/popover';
import '@ui-sdk/web/progress';
import '@ui-sdk/web/radio';
import '@ui-sdk/web/rating';
import '@ui-sdk/web/scroll-area';
import '@ui-sdk/web/segmented-control';
import '@ui-sdk/web/select';
import '@ui-sdk/web/separator';
import '@ui-sdk/web/slider';
import '@ui-sdk/web/switch';
import '@ui-sdk/web/tabs';
import '@ui-sdk/web/timeline';
import '@ui-sdk/web/toggle';
import '@ui-sdk/web/tooltip';

import { FRAME, type FrameFetched, type FrameWork } from './visual-frame.ts';

let works: FrameWork[] = [];
const watchers = new Set<(works: FrameWork[]) => void>();

function onWorks(watch: (works: FrameWork[]) => void): () => void {
  watchers.add(watch);
  watch(works);
  return () => void watchers.delete(watch);
}

const jarvis = {
  say: (text: string) => parent.postMessage({ [FRAME.say]: String(text) }, '*'),
  works: () => works,
  onWorks,
};

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const given = (event.data as Record<string, unknown> | null)?.[FRAME.works];
  if (!Array.isArray(given)) return;
  works = given as FrameWork[];
  for (const watch of watchers) watch(works);
});

const NULL_BODY = new Set([101, 103, 204, 205, 304]);
const fetching = new Map<string, (answer: FrameFetched) => void>();

async function frameFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const reading = request.method === 'GET' || request.method === 'HEAD';
  const body = reading ? undefined : await request.text();
  const id = crypto.randomUUID();
  const answer = await new Promise<FrameFetched>((resolve) => {
    fetching.set(id, resolve);
    parent.postMessage(
      {
        [FRAME.fetch]: {
          id,
          url: request.url,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          ...(body === undefined ? {} : { body }),
        },
      },
      '*',
    );
  });
  if ('error' in answer) throw new TypeError(answer.error);
  return new Response(NULL_BODY.has(answer.status) || request.method === 'HEAD' ? null : answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const answer = (event.data as Record<string, unknown> | null)?.[FRAME.fetched] as FrameFetched | undefined;
  if (!answer || typeof answer.id !== 'string') return;
  fetching.get(answer.id)?.(answer);
  fetching.delete(answer.id);
});

Object.assign(globalThis, { jarvis, fetch: frameFetch });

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
