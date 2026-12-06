import { describe, expect, it } from 'vitest';

import { followWrapper, type Ipc, type Streamed, wrapperFetch } from '../../app/wrapper-link.ts';

function fakeIpc(answer: (command: string, args: Record<string, unknown>) => unknown) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let listener: ((message: Streamed) => void) | null = null;
  const ipc: Ipc = {
    invoke: <T>(command: string, args: Record<string, unknown>) => {
      calls.push({ command, args });
      return Promise.resolve(answer(command, args)) as Promise<T>;
    },
    channel: <T>(onMessage: (message: T) => void) => {
      listener = onMessage as (message: Streamed) => void;
      return 'channel';
    },
  };
  return { ipc, calls, send: (message: Streamed) => listener?.(message) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('wrapperFetch', () => {
  it('sends the request through the app and gives back a response', async () => {
    const { ipc, calls } = fakeIpc(() => ({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
    const response = await wrapperFetch(
      'http://127.0.0.1:8790/actions/a/answer',
      { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{}', timeoutMs: 10_000 },
      ipc,
    );
    expect(calls).toEqual([
      {
        command: 'wrapper_fetch',
        args: {
          asked: {
            method: 'POST',
            url: 'http://127.0.0.1:8790/actions/a/answer',
            headers: { authorization: 'Bearer t' },
            body: '{}',
            timeoutMs: 10_000,
          },
        },
      },
    ]);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ ok: true });
  });

  it('makes a bodiless response for 204', async () => {
    const { ipc } = fakeIpc(() => ({ status: 204, contentType: null, body: '' }));
    const response = await wrapperFetch('http://127.0.0.1:8790/x', {}, ipc);
    expect(response.status).toBe(204);
    expect(response.ok).toBe(true);
  });

  it('gives up when the signal aborts before the answer', async () => {
    const { ipc } = fakeIpc(() => new Promise(() => undefined));
    const controller = new AbortController();
    const fetched = wrapperFetch('http://127.0.0.1:8790/x', { signal: controller.signal }, ipc);
    controller.abort(new Error('too slow'));
    await expect(fetched).rejects.toThrow('too slow');
  });
});

describe('followWrapper', () => {
  it('passes each event on and ends when the stream ends', async () => {
    const { ipc, calls, send } = fakeIpc((command) => (command === 'follow_wrapper' ? 7 : null));
    const seen: { id: string | null; data: string }[] = [];
    const followed = followWrapper(
      'http://127.0.0.1:8790/events',
      {},
      new AbortController().signal,
      (event) => {
        seen.push(event);
      },
      ipc,
    );
    await settle();
    send({ type: 'event', id: '1', data: 'a' });
    send({ type: 'event', id: null, data: 'b' });
    send({ type: 'end', error: null });
    await followed;
    expect(seen).toEqual([
      { type: 'event', id: '1', data: 'a' },
      { type: 'event', id: null, data: 'b' },
    ]);
    expect(calls.map((call) => call.command)).toEqual(['follow_wrapper', 'unfollow_wrapper']);
    expect(calls[1]?.args).toEqual({ id: 7 });
  });

  it('fails and stops following when an event handler throws', async () => {
    const { ipc, calls, send } = fakeIpc(() => 4);
    const followed = followWrapper(
      'http://127.0.0.1:8790/events',
      {},
      new AbortController().signal,
      () => {
        throw new Error('bad event');
      },
      ipc,
    );
    await settle();
    send({ type: 'event', id: '1', data: 'x' });
    await expect(followed).rejects.toThrow('bad event');
    expect(calls.at(-1)).toEqual({ command: 'unfollow_wrapper', args: { id: 4 } });
  });

  it('fails when the stream ends with an error', async () => {
    const { ipc, send } = fakeIpc(() => 3);
    const followed = followWrapper(
      'http://127.0.0.1:8790/events',
      {},
      new AbortController().signal,
      () => undefined,
      ipc,
    );
    await settle();
    send({ type: 'end', error: 'refused' });
    await expect(followed).rejects.toThrow('refused');
  });

  it('stops following when the signal aborts, even before the app answers', async () => {
    let follow: (id: number) => void = () => undefined;
    const { ipc, calls } = fakeIpc((command) =>
      command === 'follow_wrapper' ? new Promise<number>((resolve) => (follow = resolve)) : null,
    );
    const controller = new AbortController();
    const followed = followWrapper('http://127.0.0.1:8790/events', {}, controller.signal, () => undefined, ipc);
    controller.abort();
    await followed;
    follow(9);
    await settle();
    expect(calls.filter((call) => call.command === 'unfollow_wrapper')).toEqual([
      { command: 'unfollow_wrapper', args: { id: 9 } },
    ]);
  });
});
