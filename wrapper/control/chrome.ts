import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';

import {
  BROWSER_FAILURES,
  type BrowserCommand,
  type BrowserFailure,
  type BrowserResult,
  CHROME_PROTOCOL,
} from '../../src/chrome.ts';
import { encodeMessage, MAX_TO_CHROME, MessageReader } from './native-messages.ts';

export type ChromeStatus = 'connected' | 'outdated' | 'not-connected';

type Hello = 'ready' | 'outdated' | 'closed';

interface Link {
  socket: Socket;
  pending: Map<number, (result: BrowserResult) => void>;
  hello: Promise<Hello>;
  state: Hello | 'waiting';
}

export interface ChromeBridgeOptions {
  socketPath: string;
  timeoutMs?: number;
  helloMs?: number;
}

const NOT_CONNECTED = "Jarvis's Chrome extension is not connected.";
const OUTDATED = "Jarvis's Chrome extension is from another version of Jarvis.";
const TOO_LARGE = `The step is too large for Chrome, which takes at most ${MAX_TO_CHROME / 1024 / 1024} MB: send less.`;

export class ChromeBridge {
  readonly #socketPath: string;
  readonly #timeoutMs: number;
  readonly #helloMs: number;
  readonly #links: Link[] = [];
  #server: Server | null = null;
  #nextId = 1;

  constructor(options: ChromeBridgeOptions) {
    this.#socketPath = options.socketPath;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#helloMs = options.helloMs ?? 5_000;
  }

  listen(): Promise<void> {
    rmSync(this.#socketPath, { force: true });
    const server = createServer((socket) => this.#accept(socket));
    this.#server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#socketPath, () => {
        server.off('error', reject);
        chmodSync(this.#socketPath, 0o600);
        resolve();
      });
    });
  }

  status(): ChromeStatus {
    if (this.#links.some((link) => link.state === 'ready')) return 'connected';
    if (this.#links.some((link) => link.state === 'outdated')) return 'outdated';
    return 'not-connected';
  }

  async send(command: BrowserCommand): Promise<BrowserResult> {
    for (const link of [...this.#links].reverse()) {
      const hello = await link.hello;
      if (hello === 'ready' && link.state === 'ready' && !link.socket.destroyed)
        return this.#request(link, command, this.#timeoutMs);
    }
    return this.status() === 'outdated'
      ? { ok: false, code: 'OUTDATED', message: OUTDATED }
      : { ok: false, code: 'NOT_CONNECTED', message: NOT_CONNECTED };
  }

  close(): Promise<void> {
    for (const link of this.#links) link.socket.destroy();
    const server = this.#server;
    this.#server = null;
    return new Promise((resolve) => {
      if (!server) return resolve();
      server.close(() => {
        rmSync(this.#socketPath, { force: true });
        resolve();
      });
    });
  }

  #accept(socket: Socket): void {
    let resolveHello: (hello: Hello) => void = () => undefined;
    const link: Link = {
      socket,
      pending: new Map(),
      state: 'waiting',
      hello: new Promise<Hello>((resolve) => {
        resolveHello = resolve;
      }),
    };
    const settle = (hello: Hello) => {
      if (link.state === 'waiting' || hello === 'closed') link.state = hello;
      resolveHello(hello);
    };
    this.#links.push(link);
    const reader = new MessageReader((message) => this.#reply(link, message));
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      if (reader.broken) socket.destroy();
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      const at = this.#links.indexOf(link);
      if (at !== -1) this.#links.splice(at, 1);
      settle('closed');
      for (const done of link.pending.values()) done({ ok: false, code: 'NOT_CONNECTED', message: NOT_CONNECTED });
      link.pending.clear();
    });
    void this.#request(link, { kind: 'hello' }, this.#helloMs).then((result) => {
      if (!result.ok) {
        settle(result.code === 'NOT_CONNECTED' ? 'closed' : 'outdated');
        return;
      }
      const protocol = (result.data as { protocol?: unknown } | null)?.protocol;
      settle(protocol === CHROME_PROTOCOL ? 'ready' : 'outdated');
    });
  }

  #request(link: Link, command: BrowserCommand, timeoutMs: number): Promise<BrowserResult> {
    const id = this.#nextId++;
    const frame = encodeMessage({ id, command });
    if (frame.length - 4 > MAX_TO_CHROME) return Promise.resolve({ ok: false, code: 'BAD_STEP', message: TOO_LARGE });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        link.pending.delete(id);
        resolve({ ok: false, code: 'TIMEOUT', message: `Chrome did not answer within ${timeoutMs / 1000} s.` });
      }, timeoutMs);
      link.pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      link.socket.write(frame);
    });
  }

  #reply(link: Link, message: unknown): void {
    if (!message || typeof message !== 'object') return;
    const { id, ok, data, code, message: text } = message as Record<string, unknown>;
    if (typeof id !== 'number') return;
    const done = link.pending.get(id);
    if (!done) return;
    link.pending.delete(id);
    if (ok === true) return done({ ok: true, data: data ?? null });
    done({ ok: false, code: failureCode(code), message: typeof text === 'string' ? text.slice(0, 2_000) : '' });
  }
}

function failureCode(code: unknown): BrowserFailure {
  return (BROWSER_FAILURES as readonly unknown[]).includes(code) ? (code as BrowserFailure) : 'FAILED';
}
