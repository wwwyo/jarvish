import { z } from 'zod';

import { VARIABLE } from '../src/header-value.ts';
import { FETCH_METHODS, HOST } from '../src/ui/visual.ts';
import { ALLOW, ALWAYS, alwaysOptions, permissionOptions } from './answers.ts';
import type { ActionRequest } from './events.ts';
import { passesToServer } from './extensions.ts';
import type { Words } from './words/index.ts';

const READS = new Set<string>(['GET', 'HEAD']);
const MAX_HEADERS = 30;
const MAX_RESPONSE_BYTES = 1_000_000;
const TIMEOUT_MS = 20_000;
const DETAIL_BODY = 1_000;
const HIDDEN_RESPONSE_HEADERS = new Set(['set-cookie', 'set-cookie2']);

export const visualFetchBody = z.object({
  url: z.string().min(1).max(4_000),
  method: z.enum(FETCH_METHODS),
  headers: z
    .record(z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/), z.string().max(4_000))
    .refine((headers) => Object.keys(headers).length <= MAX_HEADERS),
  body: z.string().max(200_000).optional(),
});
export type VisualFetchRequest = z.output<typeof visualFetchBody>;

export type VisualFetched =
  | { ok: true; status: number; statusText: string; headers: Record<string, string>; body: string }
  | { ok: false; message: string };

export interface VisualFetchDeps {
  hosts(conversationId: string, visualId: string): string[] | null;
  title?(conversationId: string, visualId: string): string | null;
  reads?: VisualReads;
  action(conversationId: string, request: ActionRequest): Promise<string | null>;
  readVariable(name: string): Promise<string | null>;
  words(): Words;
  fetch?: typeof fetch;
}

export const MAX_VISUAL_READS = 200;

export const VISUAL_READ = z
  .object({
    conversation: z.string().min(1).max(200),
    visual: z.string().min(1).max(200),
    title: z.string().min(1).max(80),
    host: z.string().regex(HOST),
  })
  .strict();
export type VisualRead = z.output<typeof VISUAL_READ>;

export interface VisualReads {
  items(): VisualRead[];
  add(read: VisualRead): unknown;
}

export class VisualFetch {
  readonly #deps: VisualFetchDeps;
  readonly #reads = new Map<string, Promise<boolean>>();

  constructor(deps: VisualFetchDeps) {
    this.#deps = deps;
  }

  async fetch(conversationId: string, visualId: string, request: VisualFetchRequest): Promise<VisualFetched | null> {
    const hosts = this.#deps.hosts(conversationId, visualId);
    if (hosts === null) return null;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return refused(`Not a URL: ${request.url.slice(0, 200)}`);
    }
    if (url.protocol !== 'https:') return refused('Only https is reached.');
    if (url.username || url.password || url.port) return refused('The URL may not carry a user, password or port.');
    if (!hosts.includes(url.hostname)) {
      return refused(`${url.hostname} is not among this visual's hosts. Declare it in hosts.`);
    }
    const filled = await this.#fill(request.headers);
    if ('missing' in filled) return refused(`The variable ${filled.missing} is not set.`);

    const reading = READS.has(request.method);
    const allowed = reading
      ? this.#askToRead(conversationId, visualId, request, url)
      : this.#ask(conversationId, request, url);
    if (!(await allowed)) return refused('The user did not allow this request.');

    try {
      const response = await (this.#deps.fetch ?? fetch)(url, {
        method: request.method,
        headers: filled.headers,
        ...(request.body === undefined || reading ? {} : { body: request.body }),
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await readCapped(response, MAX_RESPONSE_BYTES);
      if (body === null) return refused(`The response is larger than ${MAX_RESPONSE_BYTES} bytes.`);
      const headers: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        if (!HIDDEN_RESPONSE_HEADERS.has(name)) headers[name] = filled.hide(value);
      });
      return { ok: true, status: response.status, statusText: response.statusText, headers, body: filled.hide(body) };
    } catch (error) {
      return refused(`The request failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500));
    }
  }

  #askToRead(conversationId: string, visualId: string, request: VisualFetchRequest, url: URL): Promise<boolean> {
    const key = `${conversationId}\n${visualId}\n${url.hostname}`;
    const known = this.#reads.get(key);
    if (known) return known;
    const title = this.#deps.title?.(conversationId, visualId) ?? null;
    const read = title === null ? null : { conversation: conversationId, visual: visualId, title, host: url.hostname };
    const same = (kept: VisualRead) =>
      kept.conversation === conversationId && kept.visual === visualId && kept.host === url.hostname;
    if (read && this.#deps.reads?.items().some(same)) return Promise.resolve(true);
    const asked = this.#ask(conversationId, request, url, read);
    this.#reads.set(key, asked);
    const forget = () => this.#reads.delete(key);
    asked.then((allowed) => {
      if (!allowed || this.#deps.reads?.items().some(same)) forget();
    }, forget);
    return asked;
  }

  async #ask(
    conversationId: string,
    request: VisualFetchRequest,
    url: URL,
    read: VisualRead | null = null,
  ): Promise<boolean> {
    const w = this.#deps.words();
    const reads = read ? this.#deps.reads : undefined;
    const choice = await this.#deps.action(conversationId, {
      kind: 'permission',
      question: w.ask(w.step.visualFetch(request.method, url.hostname)),
      options: reads ? alwaysOptions(w) : permissionOptions(w),
      detail: [read && reads ? w.visualReadAlways(read.title, read.host) : '', detailOf(request, url)]
        .filter(Boolean)
        .join('\n\n'),
    });
    if (read && reads && choice === ALWAYS) reads.add(read);
    return choice === ALLOW || (reads !== undefined && choice === ALWAYS);
  }

  async #fill(
    headers: Record<string, string>,
  ): Promise<{ headers: Record<string, string>; hide: (text: string) => string } | { missing: string }> {
    const values = new Map<string, string>();
    for (const value of Object.values(headers)) {
      for (const [, name] of value.matchAll(VARIABLE)) {
        if (name === undefined || values.has(name)) continue;
        const kept = passesToServer(name) ? await this.#deps.readVariable(name) : null;
        if (kept === null) return { missing: name };
        values.set(name, kept);
      }
    }
    const filled = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        value.replace(VARIABLE, (_, variable: string) => values.get(variable) ?? ''),
      ]),
    );
    const hide = (text: string) => {
      let hidden = text;
      for (const [name, value] of values) if (value.length >= 4) hidden = hidden.split(value).join(`\${${name}}`);
      return hidden;
    };
    return { headers: filled, hide };
  }
}

function refused(message: string): VisualFetched {
  return { ok: false, message };
}

function detailOf(request: VisualFetchRequest, url: URL): string {
  const lines = [`${request.method} ${url.href}`];
  for (const [name, value] of Object.entries(request.headers)) lines.push(`${name}: ${value}`);
  if (request.body !== undefined && !READS.has(request.method)) {
    lines.push('', request.body.length > DETAIL_BODY ? `${request.body.slice(0, DETAIL_BODY)}…` : request.body);
  }
  return lines.join('\n');
}

async function readCapped(response: Response, max: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
