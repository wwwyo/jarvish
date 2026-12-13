import '@ui-sdk/core/web.css';
import { createAgent } from '@ui-sdk/web/agent';
import { elementOf } from '@ui-sdk/web/observe';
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

import { guardCallbacks } from './frame-guard.ts';
import {
  type HeldPart,
  IFRAME,
  type IframeFetched,
  type IframeWork,
  innermost,
  innermostFirst,
  MAX_IFRAME_ERROR,
  MAX_IFRAME_ERRORS,
  overlapping,
  readable,
  shareBox,
} from './frame-iframe.ts';

const ERRORS_AFTER_MS = 200;
const MAX_ERRORS_SENT = 50;
let failures: string[] = [];
let sent = 0;

function failed(text: string): void {
  if (sent + failures.length >= MAX_ERRORS_SENT || failures.includes(text)) return;
  failures.push(text.slice(0, MAX_IFRAME_ERROR));
  if (failures.length > 1) return;
  setTimeout(() => {
    const errors = failures.slice(0, MAX_IFRAME_ERRORS);
    failures = [];
    sent += errors.length;
    parent.postMessage({ [IFRAME.errors]: errors }, '*');
  }, ERRORS_AFTER_MS);
}

function reasonOf(reason: unknown): string {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`;
  try {
    return typeof reason === 'string' ? reason : JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

const HIDDEN_AFTER_CAUGHT_MS = 100;
const HIDDEN_ERROR =
  'A script in the frame threw, and the iframe hides its message. Check the code that runs as the page loads.';
let caughtAt = -Infinity;
let lastCaught: unknown;

function caught(error: unknown): void {
  caughtAt = performance.now();
  lastCaught = error;
  failed(reasonOf(error));
}

guardCallbacks(globalThis, EventTarget.prototype, caught);

addEventListener(
  'error',
  (event: Event) => {
    if (event instanceof ErrorEvent) {
      const hidden = event.error === null && /^script error\.?$/i.test(event.message);
      const again = hidden || event.error === lastCaught;
      if (again && performance.now() - caughtAt < HIDDEN_AFTER_CAUGHT_MS) return;
      failed(hidden ? HIDDEN_ERROR : `${event.message}${event.lineno ? ` (line ${event.lineno})` : ''}`);
      return;
    }
    const target = event.target as { tagName?: unknown; src?: unknown; href?: unknown } | null;
    if (target && typeof target.tagName === 'string') {
      const from =
        typeof target.src === 'string' && target.src ? target.src : typeof target.href === 'string' ? target.href : '';
      failed(`<${target.tagName.toLowerCase()}> did not load${from ? `: ${from.slice(0, 200)}` : ''}`);
    }
  },
  true,
);
addEventListener('unhandledrejection', (event) => failed(`Unhandled rejection: ${reasonOf(event.reason)}`));
addEventListener('securitypolicyviolation', (event) =>
  failed(`The iframe blocked ${event.effectiveDirective}: ${event.blockedURI || 'inline'}`),
);

let works: IframeWork[] = [];
const watchers = new Set<(works: IframeWork[]) => void>();

function onWorks(watch: (works: IframeWork[]) => void): () => void {
  watchers.add(watch);
  watch(works);
  return () => void watchers.delete(watch);
}

const jarvis = {
  say: (text: string) => parent.postMessage({ [IFRAME.say]: String(text) }, '*'),
  works: () => works,
  onWorks,
};

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const given = (event.data as Record<string, unknown> | null)?.[IFRAME.works];
  if (!Array.isArray(given)) return;
  works = given as IframeWork[];
  for (const watch of watchers) watch(works);
});

const NULL_BODY = new Set([101, 103, 204, 205, 304]);
const fetching = new Map<string, (answer: IframeFetched) => void>();

async function iframeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const reading = request.method === 'GET' || request.method === 'HEAD';
  const body = reading ? undefined : await request.text();
  const id = crypto.randomUUID();
  const answer = await new Promise<IframeFetched>((resolve) => {
    fetching.set(id, resolve);
    parent.postMessage(
      {
        [IFRAME.fetch]: {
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
  if ('error' in answer) {
    failed(`fetch ${request.method} ${request.url}: ${answer.error}`);
    throw new TypeError(answer.error);
  }
  if (answer.status >= 400)
    failed(`fetch ${request.method} ${request.url}: HTTP ${answer.status} ${answer.statusText}`.trim());
  return new Response(NULL_BODY.has(answer.status) || request.method === 'HEAD' ? null : answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const answer = (event.data as Record<string, unknown> | null)?.[IFRAME.fetched] as IframeFetched | undefined;
  if (!answer || typeof answer.id !== 'string') return;
  fetching.get(answer.id)?.(answer);
  fetching.delete(answer.id);
});

Object.assign(globalThis, { jarvis, fetch: iframeFetch });

const agent = createAgent({ allow: (step) => !step.confirm, timeout: 10_000 });
const MAX_CHANGES = 50;

function plain(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as unknown;
  } catch {
    return null;
  }
}

const NOT_PARTS = new Set(['more', 'closed']);
const MAX_BOXES = 200;

function partElement(ref: string): HTMLElement | null {
  try {
    const element = elementOf(ref);
    return element.isConnected ? element : null;
  } catch {
    return null;
  }
}

function depthOf(element: Element): number {
  let depth = 0;
  for (let up = element.parentElement; up; up = up.parentElement) depth += 1;
  return depth;
}

function at(input: { x?: unknown; y?: unknown }): unknown[] {
  const { x, y } = input;
  if (typeof x !== 'number' || typeof y !== 'number') throw new Error('at needs x and y');
  const hit = document.elementFromPoint(x, y);
  if (!hit || hit === document.body || hit === document.documentElement) return [];
  if (hit.closest('[data-agent-hidden]')) return [];
  const held = agent.snapshot().flatMap((it): HeldPart[] => {
    const element = it.offPage || NOT_PARTS.has(it.ref) ? null : partElement(it.ref);
    if (!element?.contains(hit)) return [];
    return [{ ref: it.ref, component: it.component, text: it.label ?? readable(element), depth: depthOf(element) }];
  });
  return held.length > 0 ? innermostFirst(held) : [{ text: readable(hit) }];
}

function within(input: { boxes?: unknown }): unknown[][] {
  const boxes = Array.isArray(input.boxes) ? input.boxes.slice(0, MAX_BOXES) : [];
  const width = document.documentElement.scrollWidth;
  const height = document.documentElement.scrollHeight;
  const parts = agent.snapshot().flatMap((it) => {
    const element = it.offPage || NOT_PARTS.has(it.ref) ? null : partElement(it.ref);
    if (!element || element.closest('[data-agent-hidden]')) return [];
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return [];
    return [{ element, rect, ref: it.ref, component: it.component, label: it.label }];
  });
  return boxes.map((given: unknown) => {
    const box = shareBox(given);
    if (!box) return [];
    const area = {
      left: box.x * width,
      top: box.y * height,
      right: (box.x + box.w) * width,
      bottom: (box.y + box.h) * height,
    };
    if (box.w === 0 && box.h === 0) return at({ x: area.left, y: area.top });
    return innermost(overlapping(parts, area)).map(({ element, ref, component, label }) => ({
      ref,
      component,
      text: label ?? readable(element),
    }));
  });
}

async function run(method: unknown, input: unknown): Promise<unknown> {
  const given = (input && typeof input === 'object' ? input : {}) as never;
  if (method === 'at') return at(given);
  if (method === 'within') return within(given);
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
