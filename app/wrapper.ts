// The app's line to the wrapper on 127.0.0.1. The address and the client token come from the app's own
// process (it reads the token file only the owner can read); the page never stores them.
import { invoke } from '@tauri-apps/api/core';
import type { JarvisEvent, LiveEvent, SignInState } from '../wrapper/events.ts';

export type { SignInState };

export interface Connection {
  baseUrl: string;
  token: string;
}

export type StoredEvent = JarvisEvent & { seq: number };

/** Null while the wrapper is still starting (no token file yet). */
export async function connect(): Promise<Connection | null> {
  try {
    return await invoke<Connection>('connection');
  } catch {
    return null;
  }
}

/** Opens a sign-in or settings link in the owner's browser; the app only allows known hosts. */
export function openLink(url: string): Promise<void> {
  return invoke('open_link', { url });
}

export type SendResult =
  | { turnId: string; seq: number }
  | { answered: string; choice: string }
  | { retry: string; message: string }
  | { closed: string }
  | { duplicate: true };

/** Signing Claude Code in from the app. Only the Claude Code harness has it; null means there is nothing to do. */
export class SignInClient {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  async status(): Promise<SignInState | null> {
    const response = await fetch(this.#url('sign-in'), { headers: this.#headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`sign-in: HTTP ${response.status}`);
    return (await response.json()) as SignInState;
  }

  async start(): Promise<SignInState> {
    const response = await fetch(this.#url('sign-in'), { method: 'POST', headers: this.#headers() });
    if (!response.ok) throw new Error(`sign-in: HTTP ${response.status}`);
    return (await response.json()) as SignInState;
  }

  /** False when no sign-in was waiting for a code, or it was no code. */
  async code(code: string): Promise<boolean> {
    const response = await fetch(this.#url('sign-in/code'), {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    return response.status === 204;
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/claude/${path}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

export class WrapperClient {
  readonly #connection: Connection;
  readonly #conversation: string;

  constructor(connection: Connection, conversation: string) {
    this.#connection = connection;
    this.#conversation = conversation;
  }

  send(text: string, key: string): Promise<SendResult> {
    return this.#post('messages', { text, key }).then((response) => response.json() as Promise<SendResult>);
  }

  /** False when the question had already closed. */
  async answer(askId: string, choice: string): Promise<boolean> {
    const response = await this.#post(`answers/${encodeURIComponent(askId)}`, { choice }, [404]);
    return response.status === 204;
  }

  async abort(): Promise<void> {
    await this.#post('abort', {});
  }

  /** The frame's answer to a call from Jarvis (visual_read, visual_act). False when the call stopped waiting. */
  async answerVisualCall(callId: string, answer: { result: unknown } | { error: string }): Promise<boolean> {
    const response = await this.#post(`visual-calls/${encodeURIComponent(callId)}`, answer, [404]);
    return response.status === 204;
  }

  /** What the owner changed in a visual, for Jarvis's next read. */
  async visualChanges(visualId: string, changes: unknown[]): Promise<void> {
    await this.#post(`visuals/${encodeURIComponent(visualId)}/changes`, { changes }, [404]);
  }

  /**
   * Follows the conversation's events after `after`, calling `onEvent` for each (and `onLive` for the live
   * ones, which are not stored), and reconnects from the last one seen until `signal` aborts. Server-sent events are read with fetch, since EventSource cannot
   * send the token.
   */
  async follow(
    after: number,
    onEvent: (event: StoredEvent) => void,
    signal: AbortSignal,
    onLive: (event: LiveEvent) => void = () => {},
  ): Promise<void> {
    let last = after;
    while (!signal.aborted) {
      try {
        const response = await fetch(this.#url(`events?after=${last}`), { headers: this.#headers(), signal });
        if (!response.ok || !response.body) throw new Error(`events: HTTP ${response.status}`);
        for await (const event of readSse(response.body)) {
          if (!event.data) continue;
          // A live event (a call to a visual) has no id: it is never replayed.
          if (event.id === undefined) {
            onLive(JSON.parse(event.data) as LiveEvent);
            continue;
          }
          const seq = Number(event.id);
          if (!Number.isSafeInteger(seq)) continue;
          last = seq;
          onEvent({ ...(JSON.parse(event.data) as JarvisEvent), seq });
        }
      } catch (error) {
        if (signal.aborted) return;
        console.warn('[jarvis] events stream ended:', error);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  async #post(path: string, body: unknown, ok: number[] = []): Promise<Response> {
    const response = await fetch(this.#url(path), {
      method: 'POST',
      headers: { ...this.#headers(), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok && !ok.includes(response.status)) throw new Error(`${path}: HTTP ${response.status}`);
    return response;
  }

  #url(path: string): string {
    return `${this.#connection.baseUrl}/conversations/${encodeURIComponent(this.#conversation)}/${path}`;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#connection.token}` };
  }
}

async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ id?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let id: string | undefined;
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('id:')) id = line.slice(3).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      yield { id, data: data.join('\n') };
      end = buffer.indexOf('\n\n');
    }
  }
}
