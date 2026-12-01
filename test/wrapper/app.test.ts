import { afterEach, describe, expect, it } from 'vitest';
import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function post(s: Setup, path: string, body: unknown, headers = clientHeaders()) {
  return s.app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
}

describe('who may call', () => {
  it('refuses a request without the client token', async () => {
    current = setup(new FakeHarness());
    const res = await post(current, '/conversations/c1/messages', { text: 'hi', key: 'k' }, { host: HOST });
    expect(res.status).toBe(401);
  });

  it('refuses a wrong token', async () => {
    current = setup(new FakeHarness());
    const headers = clientHeaders({ authorization: 'Bearer nope' });
    const res = await post(current, '/conversations/c1/messages', { text: 'hi', key: 'k' }, headers);
    expect(res.status).toBe(401);
  });

  it('refuses another Host, as a DNS-rebound page would send', async () => {
    current = setup(new FakeHarness());
    const headers = clientHeaders({ host: 'evil.example:8790' });
    const res = await post(current, '/conversations/c1/messages', { text: 'hi', key: 'k' }, headers);
    expect(res.status).toBe(403);
  });

  it('refuses a browser request from another origin, even with the token', async () => {
    current = setup(new FakeHarness());
    const headers = clientHeaders({ origin: 'https://evil.example' });
    const res = await post(current, '/conversations/c1/messages', { text: 'hi', key: 'k' }, headers);
    expect(res.status).toBe(403);
  });

  it('takes a request from the allowed origin', async () => {
    current = setup(new FakeHarness());
    const headers = clientHeaders({ origin: `http://${HOST}` });
    const res = await post(current, '/conversations/c1/messages', { text: 'hi', key: 'k' }, headers);
    expect(res.status).toBe(202);
  });

  it('refuses a conversation id that is not a plain name', async () => {
    current = setup(new FakeHarness());
    const res = await post(current, '/conversations/a.b/messages', { text: 'hi', key: 'k' });
    expect(res.status).toBe(400);
  });

  it('refuses the MCP server and the hooks without a session token', async () => {
    current = setup(new FakeHarness(), { hooks: async () => null });
    const mcp = await current.app.request('/mcp', { method: 'POST', headers: { host: HOST }, body: '{}' });
    expect(mcp.status).toBe(401);
    const hooks = await current.app.request('/hooks', {
      method: 'POST',
      headers: { host: HOST, authorization: 'Bearer unknown' },
      body: '{}',
    });
    expect(hooks.status).toBe(401);
  });
});

describe('a conversation', () => {
  it('answers a message with a turn the clients can follow', async () => {
    current = setup(new FakeHarness());
    const res = await post(current, '/conversations/c1/messages', { text: 'こんにちは', key: 'k1' });
    expect(res.status).toBe(202);
    const { turnId } = (await res.json()) as { turnId: string };
    expect(eventsOf(current.store, 'c1')).toEqual([
      { type: 'turn-start', turnId, text: 'こんにちは' },
      { type: 'text-delta', turnId, text: 'echo: こんにちは' },
      { type: 'turn-end', turnId, reason: 'completed' },
    ]);
  });

  it('takes a message once per idempotency key', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'one', key: 'same' });
    const again = await post(current, '/conversations/c1/messages', { text: 'one', key: 'same' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ duplicate: true });
    expect(harness.sent).toEqual(['one']);
  });

  it('takes a key again when the harness never took the words', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    harness.onSend = () => {
      throw new Error('not taken');
    };
    const first = await post(current, '/conversations/c1/messages', { text: 'one', key: 'same' });
    expect(first.status).toBe(202);
    expect(eventsOf(current.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'failed' });
    harness.onSend = null;
    const again = await post(current, '/conversations/c1/messages', { text: 'one', key: 'same' });
    expect(again.status).toBe(202);
    expect(harness.sent).toEqual(['one', 'one']);
  });

  it('streams stored events from an offset as server-sent events', async () => {
    current = setup(new FakeHarness());
    await post(current, '/conversations/c1/messages', { text: 'a', key: 'k1' });
    const res = await current.app.request('/conversations/c1/events?after=1', { headers: clientHeaders() });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    let text = '';
    while (!text.includes('event: turn-end')) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    expect(text).not.toContain('event: turn-start');
    expect(text).toMatch(/event: text-delta\ndata: .*\nid: 2\n/);
    expect(text).toContain('"text":"echo: a"');
  });

  it('stops the turn in progress when a new message arrives', async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {}; // never answers
    current = setup(harness);
    const first = (await (await post(current, '/conversations/c1/messages', { text: 'long', key: 'k1' })).json()) as {
      turnId: string;
    };
    await post(current, '/conversations/c1/messages', { text: 'next', key: 'k2' });
    expect(harness.aborted).toBe(1);
    expect(eventsOf(current.store, 'c1')).toContainEqual({ type: 'turn-end', turnId: first.turnId, reason: 'aborted' });
  });

  it('asks the person and passes the answer back to the harness', async () => {
    const harness = new FakeHarness();
    const answers: boolean[] = [];
    harness.onSend = (context, turnId) => {
      void context.ask('ファイルを消します。いいですか？').then((yes) => {
        answers.push(yes);
        context.emit({ type: 'turn-end', turnId, reason: 'completed' });
      });
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const s = current;
    const ask = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'ask'));
    expect(ask).toMatchObject({ question: 'ファイルを消します。いいですか？' });
    const askId = (ask as { askId: string }).askId;

    const res = await post(current, `/conversations/c1/answers/${askId}`, { yes: true });
    expect(res.status).toBe(204);
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([true]);
    expect(eventsOf(current.store, 'c1')).toContainEqual({ type: 'ask-closed', askId, yes: true, by: 'person' });

    const late = await post(current, `/conversations/c1/answers/${askId}`, { yes: true });
    expect(late.status).toBe(404);
  });

  it('counts an unanswered question as no', async () => {
    const harness = new FakeHarness();
    const answers: boolean[] = [];
    harness.onSend = (context) => {
      void context.ask('いいですか？').then((yes) => answers.push(yes));
    };
    current = setup(harness, { askTimeoutMs: 20 });
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([false]);
    expect(eventsOf(current.store, 'c1').find((e) => e.type === 'ask-closed')).toMatchObject({ by: 'timeout' });
  });

  it('closes an open question as no when the turn is stopped', async () => {
    const harness = new FakeHarness();
    const answers: boolean[] = [];
    harness.onSend = (context) => {
      void context.ask('いいですか？').then((yes) => answers.push(yes));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const res = await post(current, '/conversations/c1/abort', {});
    expect(res.status).toBe(204);
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([false]);
  });

  it('remembers the harness session so a restart can resume it', async () => {
    current = setup(new FakeHarness());
    await post(current, '/conversations/c1/messages', { text: 'a', key: 'k1' });
    expect(current.store.conversation('c1')).toMatchObject({ harness: 'fake', harnessSession: 'fake-c1' });
  });
});
