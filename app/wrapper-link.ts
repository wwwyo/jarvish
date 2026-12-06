import { Channel, invoke } from '@tauri-apps/api/core';

export interface WrapperRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface Answered {
  status: number;
  contentType: string | null;
  body: string;
}

export type Streamed = { type: 'event'; id: string | null; data: string } | { type: 'end'; error: string | null };

export interface Ipc {
  invoke<T>(command: string, args: Record<string, unknown>): Promise<T>;
  channel<T>(onMessage: (message: T) => void): unknown;
}

const TAURI: Ipc = {
  invoke: (command, args) => invoke(command, args),
  channel: (onMessage) => {
    const channel = new Channel<Parameters<typeof onMessage>[0]>();
    channel.onmessage = onMessage;
    return channel;
  },
};

const NO_BODY = new Set([101, 204, 205, 304]);

export async function wrapperFetch(url: string, request: WrapperRequest = {}, ipc: Ipc = TAURI): Promise<Response> {
  request.signal?.throwIfAborted();
  const asked = ipc.invoke<Answered>('wrapper_fetch', {
    asked: {
      method: request.method ?? 'GET',
      url,
      headers: request.headers ?? {},
      body: request.body ?? null,
      timeoutMs: request.timeoutMs ?? null,
    },
  });
  const answered = await (request.signal ? untilAborted(asked, request.signal) : asked);
  return new Response(NO_BODY.has(answered.status) ? null : answered.body, {
    status: answered.status,
    headers: answered.contentType ? { 'content-type': answered.contentType } : {},
  });
}

export function followWrapper(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  onEvent: (event: { id: string | null; data: string }) => void,
  ipc: Ipc = TAURI,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let id: number | null = null;
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', stop);
      if (id !== null) void ipc.invoke('unfollow_wrapper', { id }).catch(() => undefined);
      if (error) reject(error);
      else resolve();
    };
    const stop = () => finish();
    const channel = ipc.channel<Streamed>((message) => {
      if (done) return;
      if (message.type === 'end') return finish(message.error ? new Error(message.error) : undefined);
      try {
        onEvent(message);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
    if (signal.aborted) return finish();
    signal.addEventListener('abort', stop, { once: true });
    ipc.invoke<number>('follow_wrapper', { url, headers, onEvent: channel }).then(
      (following) => {
        id = following;
        if (done) void ipc.invoke('unfollow_wrapper', { id }).catch(() => undefined);
      },
      (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
    );
  });
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}
