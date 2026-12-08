import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

import { type Options, type Query, query as sdkQuery, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import type { TidyRequest } from '../harness.ts';
import { API_KEY_HELPER } from '../keychain.ts';
import type { ClaudeAuth } from './harness.ts';

export const TIDY_MODEL = 'claude-haiku-5-5';
export const TIDIER_IDLE_MS = 10 * 60_000;
export const CLEAR_COMMAND = '/clear';
export const CLEAR_WAIT_MS = 5_000;

export type TidierQuery = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

export interface TidierOptions {
  claudeBin: string;
  env: () => Record<string, string>;
  auth: () => ClaudeAuth;
  query?: TidierQuery;
  idleMs?: number;
}

interface Live {
  query: Query;
  inbox: Messages;
  system: string;
  auth: ClaudeAuth;
  waiting: ((text: string | null) => void)[];
}

export class ClaudeTidier {
  readonly #options: TidierOptions;
  #live: Live | null = null;
  #asked: Live | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #idle: ReturnType<typeof setTimeout> | undefined;

  constructor(options: TidierOptions) {
    this.#options = options;
  }

  warm(system: string): void {
    this.#ensure(system);
    this.#rest();
  }

  tidy(request: TidyRequest): Promise<string | null> {
    const answer = this.#queue.then(() => this.#ask(request));
    this.#queue = answer.then(
      () => this.#clear(),
      () => undefined,
    );
    return answer;
  }

  close(): void {
    clearTimeout(this.#idle);
    this.#end(this.#live);
  }

  async #ask({ system, prompt, signal }: TidyRequest): Promise<string | null> {
    if (signal.aborted) return null;
    const live = this.#ensure(system);
    this.#asked = live;
    const answer = this.#send(live, prompt);
    const stop = () => {
      this.#end(live);
      this.#ensure(system);
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      return await answer;
    } finally {
      signal.removeEventListener('abort', stop);
      this.#rest();
    }
  }

  async #clear(): Promise<void> {
    const live = this.#asked;
    this.#asked = null;
    if (!live || this.#live !== live) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), CLEAR_WAIT_MS);
    });
    const cleared = await Promise.race([this.#send(live, CLEAR_COMMAND), late]);
    clearTimeout(timer);
    if (cleared === 'late') this.#end(live);
  }

  #send(live: Live, text: string): Promise<string | null> {
    if (this.#live !== live) return Promise.resolve(null);
    return new Promise((resolve) => {
      live.waiting.push(resolve);
      live.inbox.push({
        type: 'user',
        message: { role: 'user', content: text },
        parent_tool_use_id: null,
        uuid: randomUUID() as SDKUserMessage['uuid'],
      });
    });
  }

  #ensure(system: string): Live {
    const auth = this.#options.auth();
    const live = this.#live;
    if (live && live.system === system && live.auth === auth) return live;
    this.#end(live);
    const inbox = new Messages();
    const query = (this.#options.query ?? (sdkQuery as TidierQuery))({
      prompt: inbox,
      options: {
        pathToClaudeCodeExecutable: this.#options.claudeBin,
        cwd: tmpdir(),
        env: this.#options.env(),
        settingSources: [],
        settings: (auth === 'api-key' ? { apiKeyHelper: API_KEY_HELPER } : {}) as Options['settings'],
        strictMcpConfig: true,
        tools: [],
        persistSession: false,
        systemPrompt: system,
        model: TIDY_MODEL,
        stderr: (data) => {
          if (data.trim()) console.error(`[claude tidy] ${data.trimEnd()}`);
        },
      },
    });
    const started: Live = { query, inbox, system, auth, waiting: [] };
    this.#live = started;
    void this.#read(started);
    return started;
  }

  async #read(live: Live): Promise<void> {
    try {
      for await (const message of live.query) {
        if (message.type !== 'result') continue;
        live.waiting.shift()?.(message.subtype === 'success' ? message.result : null);
      }
    } catch (error) {
      console.error('[claude tidy] stopped:', error instanceof Error ? error.message : error);
    } finally {
      this.#end(live);
    }
  }

  #end(live: Live | null): void {
    if (!live) return;
    if (this.#live === live) this.#live = null;
    for (const waiting of live.waiting.splice(0)) waiting(null);
    live.inbox.close();
    live.query.close();
  }

  #rest(): void {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.#end(this.#live), this.#options.idleMs ?? TIDIER_IDLE_MS);
    this.#idle.unref?.();
  }
}

class Messages implements AsyncIterable<SDKUserMessage> {
  #queue: SDKUserMessage[] = [];
  #waiting: ((result: IteratorResult<SDKUserMessage>) => void) | null = null;
  #closed = false;

  push(message: SDKUserMessage): void {
    if (this.#closed) return;
    const waiting = this.#waiting;
    this.#waiting = null;
    if (waiting) waiting({ value: message, done: false });
    else this.#queue.push(message);
  }

  close(): void {
    this.#closed = true;
    this.#waiting?.({ value: undefined, done: true });
    this.#waiting = null;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const next = this.#queue.shift();
        if (next) return Promise.resolve({ value: next, done: false });
        if (this.#closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.#waiting = resolve;
        });
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
