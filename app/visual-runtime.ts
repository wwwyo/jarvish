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

import { FRAME, type FrameFetched, type FrameWork, MAX_FRAME_ERROR, MAX_FRAME_ERRORS } from './visual-frame.ts';

const ERRORS_AFTER_MS = 200;
const MAX_ERRORS_SENT = 50;
let failures: string[] = [];
let sent = 0;

function failed(text: string): void {
  if (sent + failures.length >= MAX_ERRORS_SENT || failures.includes(text)) return;
  failures.push(text.slice(0, MAX_FRAME_ERROR));
  if (failures.length > 1) return;
  setTimeout(() => {
    const errors = failures.slice(0, MAX_FRAME_ERRORS);
    failures = [];
    sent += errors.length;
    parent.postMessage({ [FRAME.errors]: errors }, '*');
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
  'A script in the visual threw, and the frame hides its message. Check the code that runs as the page loads.';
let caughtAt = -Infinity;
let lastCaught: unknown;

function caught(error: unknown): void {
  caughtAt = performance.now();
  lastCaught = error;
  failed(reasonOf(error));
}

type Callback = (...args: never[]) => unknown;

function guarded<T extends Callback>(callback: T): T {
  return function (this: unknown, ...args: Parameters<T>) {
    try {
      return callback.apply(this, args);
    } catch (error) {
      caught(error);
      throw error;
    }
  } as T;
}

function guardFirst<K extends 'setTimeout' | 'setInterval' | 'requestAnimationFrame' | 'queueMicrotask'>(name: K) {
  const original = globalThis[name] as unknown as (...args: unknown[]) => unknown;
  Object.assign(globalThis, {
    [name]: (callback: unknown, ...rest: unknown[]) =>
      original(typeof callback === 'function' ? guarded(callback as Callback) : callback, ...rest),
  });
}

for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'queueMicrotask'] as const) guardFirst(name);

const listeners = new WeakMap<object, EventListener>();
const listen = EventTarget.prototype.addEventListener;
const unlisten = EventTarget.prototype.removeEventListener;

function listenerFor(given: EventListenerOrEventListenerObject): EventListener {
  let made = listeners.get(given);
  if (!made) {
    made =
      typeof given === 'function'
        ? guarded(given)
        : guarded(function (this: unknown, event: Event) {
            return given.handleEvent(event);
          });
    listeners.set(given, made);
  }
  return made;
}

EventTarget.prototype.addEventListener = function (type, given, options) {
  listen.call(this, type, given ? listenerFor(given) : given, options);
};
EventTarget.prototype.removeEventListener = function (type, given, options) {
  unlisten.call(this, type, given ? (listeners.get(given) ?? given) : given, options);
};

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
  failed(`The frame blocked ${event.effectiveDirective}: ${event.blockedURI || 'inline'}`),
);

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
