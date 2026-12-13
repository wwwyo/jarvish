import { afterEach, describe, expect, it } from 'vitest';

import { ALLOW, DENY, permissionOptions } from '../../wrapper/answers.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { OTEL_RELAY_PATH } from '../../wrapper/telemetry.ts';
import { ja } from '../../wrapper/words/index.ts';
import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

const DELETE: ActionRequest = {
  kind: 'permission',
  question: 'ファイルを消します。いいですか？',
  options: permissionOptions(ja),
};
const CITIES: ActionRequest = {
  kind: 'question',
  question: 'どこに泊まりますか？',
  options: [
    { id: 'tokyo', label: '東京' },
    { id: 'osaka', label: '大阪' },
  ],
};

async function askOf(s: Setup): Promise<string> {
  const action = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'action'));
  return (action as { actionId: string }).actionId;
}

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

  it("answers the app page's preflight from an allowed origin only", async () => {
    current = setup(new FakeHarness());
    const preflight = (origin: string) =>
      current?.app.request('/conversations/c1/messages', {
        method: 'OPTIONS',
        headers: {
          host: HOST,
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        },
      });
    const ok = await preflight(`http://${HOST}`);
    expect(ok?.status).toBe(204);
    expect(ok?.headers.get('access-control-allow-origin')).toBe(`http://${HOST}`);
    expect(ok?.headers.get('access-control-allow-headers')).toContain('authorization');
    expect((await preflight('https://evil.example'))?.status).toBe(403);
  });

  it('refuses a conversation id that is not a plain name', async () => {
    current = setup(new FakeHarness());
    const res = await post(current, '/conversations/a.b/messages', { text: 'hi', key: 'k' });
    expect(res.status).toBe(400);
  });

  it('refuses the MCP server without a session token', async () => {
    current = setup(new FakeHarness());
    const mcp = await current.app.request('/mcp', { method: 'POST', headers: { host: HOST }, body: '{}' });
    expect(mcp.status).toBe(401);
  });
});

describe('a conversation', () => {
  const PIXEL = { type: 'image/png', data: 'iVBORw0KGgo=', thumb: '/9j/4AAQ' } as const;

  it('hands pasted images to Claude and keeps only their thumbnails in the conversation', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    const res = await post(current, '/conversations/c1/messages', { text: 'これ何？', key: 'k1', images: [PIXEL] });
    expect(res.status).toBe(202);
    const { turnId } = (await res.json()) as { turnId: string };
    expect(harness.images).toEqual([[{ type: 'image/png', data: 'iVBORw0KGgo=' }]]);
    expect(eventsOf(current.store, 'c1')[0]).toEqual({
      type: 'turn-start',
      turnId,
      text: 'これ何？',
      images: ['/9j/4AAQ'],
    });
  });

  it('sends images alone, without words', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    const res = await post(current, '/conversations/c1/messages', { text: '', key: 'k1', images: [PIXEL] });
    expect(res.status).toBe(202);
    expect(harness.images).toHaveLength(1);
  });

  it('refuses a message with neither words nor images, and an image of another kind', async () => {
    current = setup(new FakeHarness());
    expect((await post(current, '/conversations/c1/messages', { text: ' ', key: 'k1' })).status).toBe(400);
    const svg = { ...PIXEL, type: 'image/svg+xml' };
    expect((await post(current, '/conversations/c1/messages', { text: 'x', key: 'k2', images: [svg] })).status).toBe(
      400,
    );
  });

  it('answers a message with a turn the clients can follow', async () => {
    current = setup(new FakeHarness());
    const res = await post(current, '/conversations/c1/messages', { text: 'こんにちは', key: 'k1' });
    expect(res.status).toBe(202);
    const { turnId, seq } = (await res.json()) as { turnId: string; seq: number };
    expect(seq).toBe(1);
    expect(eventsOf(current.store, 'c1')).toEqual([
      { type: 'turn-start', turnId, text: 'こんにちは' },
      { type: 'text-delta', turnId, text: 'echo: こんにちは' },
      { type: 'turn-end', turnId, reason: 'completed' },
    ]);
  });

  it('keeps the answer as plain text, without Markdown marks', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => {
      context.emit({ type: 'text-delta', turnId, text: '`SOUL.md` を**書き換え' });
      context.emit({ type: 'text-delta', turnId, text: '**れば反映されます' });
      context.emit({ type: 'text-end', turnId });
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    current = setup(harness);
    const { turnId } = (await (
      await post(current, '/conversations/c1/messages', { text: 'soul', key: 'k1' })
    ).json()) as {
      turnId: string;
    };
    const said = eventsOf(current.store, 'c1')
      .filter((event) => event.type === 'text-delta')
      .map((event) => (event.type === 'text-delta' ? event.text : ''))
      .join('');
    expect(said).toBe('SOUL.md を書き換えれば反映されます');
    expect(eventsOf(current.store, 'c1').at(-1)).toEqual({ type: 'turn-end', turnId, reason: 'completed' });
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

  it('gives a message that comes while a turn works to that turn, without stopping it', async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    harness.onAdd = (context, turnId, text) => {
      setTimeout(() => {
        context.emit({ type: 'text-delta', turnId, text: `noted: ${text}` });
        context.emit({ type: 'turn-end', turnId, reason: 'completed' });
      }, 10);
    };
    const app = setup(harness);
    current = app;
    const first = (await (await post(app, '/conversations/c1/messages', { text: 'long', key: 'k1' })).json()) as {
      turnId: string;
    };
    const res = await post(app, '/conversations/c1/messages', { text: 'next', key: 'k2' });
    expect(res.status).toBe(202);
    const added = (await res.json()) as { turnId: string; seq: number; added: boolean };
    expect(added).toMatchObject({ turnId: first.turnId, added: true });
    expect(harness.aborted).toBe(0);
    expect(harness.sent).toEqual(['long']);
    expect(harness.added).toEqual(['next']);
    await waitFor(() => eventsOf(app.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(app.store, 'c1')).toEqual([
      { type: 'turn-start', turnId: first.turnId, text: 'long' },
      { type: 'turn-add', turnId: first.turnId, text: 'next' },
      { type: 'text-delta', turnId: first.turnId, text: 'noted: next' },
      { type: 'turn-end', turnId: first.turnId, reason: 'completed' },
    ]);
    await post(app, '/conversations/c1/messages', { text: 'then', key: 'k3' });
    expect(harness.sent).toEqual(['long', 'then']);
  });

  it('stops the turn in progress for a new message only when the harness cannot take the words in it', async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    harness.canAdd = false;
    current = setup(harness);
    const first = (await (await post(current, '/conversations/c1/messages', { text: 'long', key: 'k1' })).json()) as {
      turnId: string;
    };
    await post(current, '/conversations/c1/messages', { text: 'next', key: 'k2' });
    expect(harness.aborted).toBe(1);
    expect(harness.sent).toEqual(['long', 'next']);
    expect(eventsOf(current.store, 'c1')).toContainEqual({ type: 'turn-end', turnId: first.turnId, reason: 'aborted' });
  });

  it('still stops on purpose: the stop asked for (barge-in on the API) ends the turn at work', async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    current = setup(harness);
    const first = (await (await post(current, '/conversations/c1/messages', { text: 'long', key: 'k1' })).json()) as {
      turnId: string;
    };
    const res = await post(current, '/conversations/c1/abort', {});
    expect(res.status).toBeLessThan(300);
    expect(harness.aborted).toBe(1);
    expect(eventsOf(current.store, 'c1')).toContainEqual({ type: 'turn-end', turnId: first.turnId, reason: 'aborted' });
  });

  it('asks the person and passes the picked option back to the harness', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context, turnId) => {
      void context.action(DELETE).then((choice) => {
        answers.push(choice);
        context.emit({ type: 'turn-end', turnId, reason: 'completed' });
      });
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const actionId = await askOf(current);
    expect(eventsOf(current.store, 'c1').find((e) => e.type === 'action')).toMatchObject(DELETE);

    const wrong = await post(current, `/conversations/c1/answers/${actionId}`, { choice: 'maybe' });
    expect(wrong.status).toBe(404);
    const res = await post(current, `/conversations/c1/answers/${actionId}`, { choice: ALLOW });
    expect(res.status).toBe(204);
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([ALLOW]);
    expect(eventsOf(current.store, 'c1')).toContainEqual({
      type: 'action-closed',
      actionId,
      choice: ALLOW,
      by: 'person',
    });

    const late = await post(current, `/conversations/c1/answers/${actionId}`, { choice: ALLOW });
    expect(late.status).toBe(404);
  });

  it('shows the same question asked twice while it is open as one card, and answers both', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context) => {
      void context.action(DELETE).then((choice) => answers.push(choice));
      void context.action(DELETE).then((choice) => answers.push(choice));
      void context.action(CITIES).then((choice) => answers.push(choice));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    await waitFor(
      () => eventsOf(current?.store as Setup['store'], 'c1').filter((e) => e.type === 'action').length >= 2,
    );
    const actions = eventsOf(current.store, 'c1').filter((e) => e.type === 'action');
    expect(actions.map((e) => (e as { question: string }).question)).toEqual([DELETE.question, CITIES.question]);

    const actionId = (actions[0] as { actionId: string }).actionId;
    await post(current, `/conversations/c1/answers/${actionId}`, { choice: ALLOW });
    await waitFor(() => answers.length >= 2);
    expect(answers).toEqual([ALLOW, ALLOW]);
    await post(current, `/conversations/c1/answers/${(actions[1] as { actionId: string }).actionId}`, {
      choice: 'tokyo',
    });
    await waitFor(() => answers.length >= 3);
  });

  it('lists the actions answered before, newest first, without the open ones', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context) => {
      void context.action({ ...DELETE, detail: 'rm notes.md' }).then((choice) => answers.push(choice));
      void context.action(CITIES).then((choice) => answers.push(choice));
    };
    current = setup(harness);
    const past = async () => {
      const res = await (current as Setup).app.request('/conversations/c1/past-actions', { headers: clientHeaders() });
      return ((await res.json()) as { actions: { question: string; choice: string | null }[] }).actions;
    };
    expect(await past()).toEqual([]);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    await waitFor(
      () => eventsOf(current?.store as Setup['store'], 'c1').filter((e) => e.type === 'action').length >= 2,
    );
    const [first, second] = eventsOf(current.store, 'c1')
      .filter((e) => e.type === 'action')
      .map((e) => (e as { actionId: string }).actionId);
    await post(current, `/conversations/c1/answers/${first}`, { choice: ALLOW });
    await waitFor(() => answers.length >= 1);
    expect(await past()).toEqual([
      expect.objectContaining({ actionId: first, question: DELETE.question, detail: 'rm notes.md', choice: ALLOW }),
    ]);
    await post(current, `/conversations/c1/answers/${second}`, { choice: 'osaka' });
    await waitFor(() => answers.length >= 2);
    expect((await past()).map(({ question, choice }) => [question, choice])).toEqual([
      [CITIES.question, 'osaka'],
      [DELETE.question, ALLOW],
    ]);
  });

  it('asks the same question again once the first is answered', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context) => {
      void context.action(DELETE).then(() => context.action(DELETE));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const first = await askOf(current);
    await post(current, `/conversations/c1/answers/${first}`, { choice: ALLOW });
    const again = await waitFor(
      () => eventsOf(current?.store as Setup['store'], 'c1').filter((e) => e.type === 'action')[1],
    );
    await post(current, `/conversations/c1/answers/${(again as { actionId: string }).actionId}`, { choice: ALLOW });
  });

  it('shows the same notice once a turn, and again in the next turn', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => {
      context.emit({ type: 'notice', kind: 'permission', message: 'Turn on Accessibility.' });
      context.emit({ type: 'notice', kind: 'permission', message: 'Turn on Accessibility.' });
      context.emit({ type: 'notice', kind: 'warning', message: 'Something else.' });
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    current = setup(harness);
    const notices = () => eventsOf(current?.store as Setup['store'], 'c1').filter((e) => e.type === 'notice');
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    await waitFor(() => notices().length >= 2);
    expect(notices().map((e) => (e as { message: string }).message)).toEqual([
      'Turn on Accessibility.',
      'Something else.',
    ]);
    await post(current, '/conversations/c1/messages', { text: 'again', key: 'k2' });
    await waitFor(() => notices().length >= 4);
    expect(notices()).toHaveLength(4);
  });

  it('takes words sent while a question is open as its answer, not as a new turn', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context) => {
      void context.action(DELETE).then((choice) => answers.push(choice));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const actionId = await askOf(current);

    const res = await post(current, '/conversations/c1/messages', { text: 'ジャービス、やめて。', key: 'k2' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answered: actionId, choice: DENY });
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([DENY]);
    expect(harness.sent).toEqual(['go']);
    expect(eventsOf(current.store, 'c1')).toContainEqual({
      type: 'action-closed',
      actionId,
      choice: DENY,
      by: 'person',
      heard: 'ジャービス、やめて。',
    });
  });

  it('takes a form only from the card: words never send it, and its values stay out of the events', async () => {
    const harness = new FakeHarness();
    const answers: unknown[] = [];
    const FORM: ActionRequest = { ...DELETE, fields: [{ id: 'KEY', label: 'KEY', type: 'secret', required: true }] };
    harness.onSend = (context, _turnId, text) => {
      if (text !== 'go') return;
      void context.actionForm?.(FORM).then((answer) => answers.push(answer));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const actionId = await askOf(current);

    await post(current, '/conversations/c1/messages', { text: 'はい、許可します', key: 'k2' });
    await waitFor(() => harness.added.length > 0);
    expect(answers).toEqual([]);
    const empty = await post(current, `/conversations/c1/answers/${actionId}`, { choice: ALLOW });
    expect(empty.status).toBe(404);
    const sent = await post(current, `/conversations/c1/answers/${actionId}`, {
      choice: ALLOW,
      values: { KEY: 'sk-typed' },
    });
    expect(sent.status).toBe(204);
    await waitFor(() => answers.length > 0);
    expect(answers[0]).toEqual({ choice: ALLOW, values: { KEY: 'sk-typed' } });
    expect(JSON.stringify(eventsOf(current.store, 'c1'))).not.toContain('sk-typed');
  });

  it('never allows on words that do not clearly pick an option: the question stays open and they go to the turn', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context, _turnId, text) => {
      if (text === 'go') void context.action(DELETE).then((choice) => answers.push(choice));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const actionId = await askOf(current);

    const words = '今日の天気はどうなっているか教えてくれる？';
    const res = await post(current, '/conversations/c1/messages', { text: words, key: 'k2' });
    expect(await res.json()).toMatchObject({ turnId: expect.any(String), added: true });
    expect(harness.sent).toEqual(['go']);
    expect(harness.added).toEqual([words]);
    expect(harness.aborted).toBe(0);
    expect(eventsOf(current.store, 'c1').some((e) => e.type === 'action-closed')).toBe(false);
    expect(answers).toEqual([]);

    const later = await post(current, '/conversations/c1/messages', { text: '許可', key: 'k3' });
    expect(await later.json()).toEqual({ answered: actionId, choice: ALLOW });
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([ALLOW]);
  });

  it('keeps the card open through talk of any length, so only a pick, the timeout or a stop closes it', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context, _turnId, text) => {
      if (text === 'go') void context.action(DELETE).then((choice) => answers.push(choice));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const actionId = await askOf(current);

    for (const [i, words] of ['うーん', 'それより今何時？', 'いいです', 'そうだね、あとで電話するよ'].entries()) {
      const res = await post(current, '/conversations/c1/messages', { text: words, key: `t${i}` });
      expect(await res.json()).toMatchObject({ added: true });
    }
    expect(harness.added).toHaveLength(4);
    expect(eventsOf(current.store, 'c1').some((e) => e.type === 'action-closed')).toBe(false);

    const click = await post(current, `/conversations/c1/answers/${actionId}`, { choice: DENY });
    expect(click.status).toBeLessThan(300);
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([DENY]);
  });

  it('takes words as the answer to the card shown beside the list, and answers no card while another kind is shown', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, _turnId, text) => {
      if (text !== 'go') return;
      void context.action(CITIES);
      void context.action(DELETE);
    };
    current = setup(harness);
    const s = current;
    await post(s, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const [cities, del] = await waitFor(() => {
      const asked = eventsOf(s.store, 'c1').flatMap((e) => (e.type === 'action' ? [e.actionId] : []));
      return asked.length === 2 ? asked : undefined;
    });
    const say = async (text: string, key: string, card?: unknown) =>
      (await post(s, '/conversations/c1/messages', { text, key, card })).json();

    expect(await say('許可', 'k2', { kind: 'inbox', id: 'i-0000000a' })).toMatchObject({ added: true });
    expect(await say('明日の天気は？', 'k3', { kind: 'action', id: cities })).toMatchObject({ added: true });
    expect(harness.added.at(-1)).toBe(
      '明日の天気は？\n\n[Jarvis] The user has open beside the list the card waiting for their answer: "どこに泊まりますか？" ("東京", "大阪"). Their words did not pick an option; it is answered on the card.',
    );
    expect(await say('大阪', 'k4', { kind: 'action', id: cities })).toEqual({ answered: cities, choice: 'osaka' });
    expect(await say('東京', 'k5', { kind: 'past', id: cities })).toMatchObject({ added: true });
    expect(harness.added.at(-1)).toMatch(
      /^東京\n\n\[Jarvis\] The user has open beside the list a card they answered "大阪" at /,
    );
    expect(await say('許可', 'k6')).toEqual({ answered: del, choice: ALLOW });
    expect(
      (await post(s, '/conversations/c1/messages', { text: 'x', key: 'k8', card: { kind: 'space', id: 'a' } })).status,
    ).toBe(400);
  });

  it('lets Jev read words the word lists cannot, and leaves the question open when Jev is unsure', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context, _turnId, text) => {
      if (text !== 'go') return;
      void (async () => {
        answers.push(await context.action(CITIES));
        answers.push(await context.action(CITIES));
      })();
    };
    const heard: string[] = [];
    const readAnswer = async (_request: ActionRequest, words: string) => {
      heard.push(words);
      return words === '関西の方で' ? 'osaka' : null;
    };
    current = setup(harness, { readAnswer });
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const first = await askOf(current);

    const sure = await post(current, '/conversations/c1/messages', { text: '関西の方で', key: 'k2' });
    expect(await sure.json()).toEqual({ answered: first, choice: 'osaka' });
    const second = (await waitFor(
      () => eventsOf(current?.store as Setup['store'], 'c1').filter((e) => e.type === 'action')[1],
    )) as { actionId: string };
    const unsure = await post(current, '/conversations/c1/messages', { text: 'うーん', key: 'k3' });
    expect(await unsure.json()).toMatchObject({ added: true });
    expect(heard).toEqual(['関西の方で', 'うーん']);
    expect(answers).toEqual(['osaka']);
    const closed = eventsOf(current.store, 'c1').filter((e) => e.type === 'action-closed');
    expect(closed.map((e) => (e as { actionId: string }).actionId)).toEqual([first]);
    expect(second.actionId).not.toBe(first);
  });

  it('counts an unanswered question as no answer', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context) => {
      void context.action(DELETE).then((choice) => answers.push(choice));
    };
    current = setup(harness, { actionTimeoutMs: 20 });
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([null]);
    expect(eventsOf(current.store, 'c1').find((e) => e.type === 'action-closed')).toMatchObject({ by: 'timeout' });
  });

  it('closes an open question with no answer when the turn is stopped', async () => {
    const harness = new FakeHarness();
    const answers: (string | null)[] = [];
    harness.onSend = (context) => {
      void context.action(DELETE).then((choice) => answers.push(choice));
    };
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const res = await post(current, '/conversations/c1/abort', {});
    expect(res.status).toBe(204);
    await waitFor(() => answers.length > 0);
    expect(answers).toEqual([null]);
  });

  it('closes a question and a turn an earlier run left open, so words start a turn and nothing waits for good', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    current.store.append('c1', { type: 'turn-start', turnId: 'old-turn', text: 'リスタートして' });
    current.store.append('c1', {
      type: 'action',
      turnId: 'old-turn',
      actionId: 'old-action',
      ...DELETE,
    });
    await post(current, '/conversations/c1/messages', { text: '聞こえてる？', key: 'k1' });
    const events = eventsOf(current.store, 'c1');
    expect(events.slice(2, 4)).toEqual([
      { type: 'action-closed', actionId: 'old-action', choice: null, by: 'abort' },
      { type: 'turn-end', turnId: 'old-turn', reason: 'aborted' },
    ]);
    expect(events.some((e) => e.type === 'action-retry')).toBe(false);
    expect(harness.sent).toEqual(['聞こえてる？']);
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', reason: 'completed' });
  });

  it('closes what an earlier run left open before a client reads the conversation, and only once', async () => {
    current = setup(new FakeHarness());
    current.store.append('c1', {
      type: 'action',
      turnId: null,
      actionId: 'old-action',
      ...DELETE,
    });
    current.store.append('c1', { type: 'action', turnId: null, actionId: 'answered', ...DELETE });
    current.store.append('c1', { type: 'action-closed', actionId: 'answered', choice: ALLOW, by: 'person' });
    const follow = async () => {
      const res = await current!.app.request('/conversations/c1/events?after=0', { headers: clientHeaders() });
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      let text = '';
      while (!text.includes('"actionId":"old-action","choice":null')) {
        const { value } = await reader.read();
        text += new TextDecoder().decode(value);
      }
      await reader.cancel();
      return text;
    };
    const text = await follow();
    expect(text).toContain('"by":"abort"');
    await follow();
    const closed = eventsOf(current.store, 'c1').filter((e) => e.type === 'action-closed');
    expect(closed).toEqual([
      { type: 'action-closed', actionId: 'answered', choice: ALLOW, by: 'person' },
      { type: 'action-closed', actionId: 'old-action', choice: null, by: 'abort' },
    ]);
  });

  it('remembers the harness session so a restart can resume it', async () => {
    current = setup(new FakeHarness());
    await post(current, '/conversations/c1/messages', { text: 'a', key: 'k1' });
    expect(current.store.conversation('c1')).toMatchObject({ harness: 'fake', harnessSession: 'fake-c1' });
  });
});

describe('the speech vocabulary from the settings window', () => {
  const send = (s: Setup, method: string, body: unknown, headers = clientHeaders()) =>
    s.app.request('/vocabulary', { method, headers, body: JSON.stringify(body) });

  it('adds, fixes and removes a word, with the client token only', async () => {
    current = setup(new FakeHarness());
    expect((await send(current, 'PUT', { word: '風土記' }, { host: HOST })).status).toBe(401);
    const added = await send(current, 'PUT', { word: '風土記', readings: ['ふどき'] });
    expect(await added.json()).toEqual({ words: [{ word: '風土記', readings: ['ふどき'] }] });
    await send(current, 'PUT', { word: '風土記', readings: ['フドキ'] });
    const got = await current.app.request('/vocabulary', { headers: clientHeaders() });
    expect(await got.json()).toEqual({ words: [{ word: '風土記', readings: ['フドキ'] }] });
    expect((await send(current, 'PUT', { word: 'two\nlines' })).status).toBe(400);
    expect((await send(current, 'PUT', { word: '風土記', readings: ['不動機'] })).status).toBe(400);
    expect(await (await send(current, 'DELETE', { word: '風土記' })).json()).toEqual({ words: [] });
    expect((await send(current, 'DELETE', { word: '風土記' })).status).toBe(404);
  });

  it('changes a word’s spelling, keeping its readings as given', async () => {
    current = setup(new FakeHarness());
    await send(current, 'PUT', { word: '風土期', readings: ['ふどき'] });
    await send(current, 'PUT', { word: 'Jarvis' });
    const renamed = await send(current, 'PUT', { was: '風土期', word: '風土記', readings: ['ふどき'] });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({
      words: [
        { word: 'Jarvis', readings: [] },
        { word: '風土記', readings: ['ふどき'] },
      ],
    });
    expect((await send(current, 'PUT', { was: 'missing', word: 'x' })).status).toBe(404);
    expect((await send(current, 'PUT', { was: '風土記', word: 'Jarvis' })).status).toBe(409);
  });

  it("answers the settings window's preflight", async () => {
    current = setup(new FakeHarness());
    const ok = await current.app.request('/vocabulary', {
      method: 'OPTIONS',
      headers: {
        host: HOST,
        origin: `http://${HOST}`,
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-methods')).toContain('DELETE');
  });
});

describe('a conversation left quiet', () => {
  it('starts afresh after the minutes of silence the owner picked, and never when they picked 0', async () => {
    const harness = new FakeHarness();
    let now = Date.now();
    let minutes = 30;
    current = setup(harness, { idleMinutes: () => minutes, now: () => now });
    await post(current, '/conversations/c1/messages', { text: 'one', key: 'k1' });
    now += 29 * 60_000;
    await post(current, '/conversations/c1/messages', { text: 'two', key: 'k2' });
    expect(harness.contexts).toHaveLength(1);
    now += 31 * 60_000;
    await post(current, '/conversations/c1/messages', { text: 'three', key: 'k3' });
    expect(harness.contexts).toHaveLength(2);
    expect(harness.contexts[1]?.resumeId).toBeNull();
    const types = eventsOf(current.store, 'c1').map((event) => event.type);
    expect(types.indexOf('cleared')).toBe(types.lastIndexOf('turn-start') - 1);
    minutes = 0;
    now += 600 * 60_000;
    await post(current, '/conversations/c1/messages', { text: 'four', key: 'k4' });
    expect(harness.contexts).toHaveLength(2);
  });
});

describe('short words heard by the voice', () => {
  it('never sends a filler, and lets an okay through only right after an answer', async () => {
    const harness = new FakeHarness();
    let now = Date.now();
    current = setup(harness, { now: () => now });
    const voice = (text: string, key: string) =>
      post(current as Setup, '/conversations/c1/messages', { text, key, voice: true });
    expect(await (await voice('えっと、あの', 'k1')).json()).toEqual({ ignored: true });
    expect(await (await voice('うん', 'k2')).json()).toEqual({ ignored: true });
    await voice('天気は？', 'k3');
    expect((await voice('うん', 'k4')).status).toBe(202);
    now += 5 * 60_000;
    expect(await (await voice('はい', 'k5')).json()).toEqual({ ignored: true });
    expect(await (await voice('って', 'k6')).json()).toEqual({ ignored: true });
    expect((await post(current, '/conversations/c1/messages', { text: 'って', key: 'k7' })).status).toBe(202);
    expect(harness.sent).toEqual(['天気は？', 'うん', 'って']);
  });

  it('gives every word to an open question', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context) => void context.action(CITIES);
    current = setup(harness);
    await post(current, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    await askOf(current);
    const answer = await post(current, '/conversations/c1/messages', { text: 'えっと', key: 'k2', voice: true });
    expect(await answer.json()).not.toEqual({ ignored: true });
  });
});

describe('the vocabulary beside what the voice heard', () => {
  it('tells Jarvis which words a heard turn may mean, and leaves typed words alone', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    current.store.setWord('PRD', ['ぴーあーるでぃー']);
    await post(current, '/conversations/c1/messages', { text: 'ピーアールディーを見て', key: 'k1', voice: true });
    expect(harness.sent.at(-1)).toBe(
      `ピーアールディーを見て\n\n[Jarvis] Speech recognition wrote these words. In the user's vocabulary, "PRD" is said "ぴーあーるでぃー". Where the sound and the context fit, the user meant that word.`,
    );
    await post(current, '/conversations/c1/messages', { text: 'ぴーあーるでぃー', key: 'k2' });
    expect(harness.sent.at(-1)).toBe('ぴーあーるでぃー');
  });

  it('picks an option named by a vocabulary word said by its reading', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, _turnId, text) => {
      if (text === 'go') void context.action(CITIES);
    };
    current = setup(harness);
    const s = current;
    s.store.setWord('大阪', ['なにわ']);
    await post(s, '/conversations/c1/messages', { text: 'go', key: 'k1' });
    const cities = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'action')?.actionId);
    const said = await post(s, '/conversations/c1/messages', { text: 'なにわ', key: 'k2', voice: true });
    expect(await said.json()).toEqual({ answered: cities, choice: 'osaka' });
  });
});

describe('dictation from the panel', () => {
  const tidyAsk = (s: Setup, body: unknown, headers = clientHeaders()) =>
    s.app.request('/dictation', { method: 'POST', headers, body: JSON.stringify(body) });
  const asked = { text: 'えーと明日の会議', context: { app: 'Slack', terminal: false } };

  it('tidies with the client token only and refuses a malformed body', async () => {
    const seen: unknown[] = [];
    current = setup(new FakeHarness(), {
      dictation: {
        tidy: async (request) => {
          seen.push(request);
          return { text: '明日の会議。', tidied: true };
        },
        warm: () => undefined,
      },
    });
    expect((await tidyAsk(current, asked, { host: HOST, 'content-type': 'application/json' })).status).toBe(401);
    expect(seen).toEqual([]);
    expect((await tidyAsk(current, { text: '', context: { app: 'Slack', terminal: false } })).status).toBe(400);
    expect((await tidyAsk(current, { text: 'a' })).status).toBe(400);
    const ok = await tidyAsk(current, asked);
    expect(await ok.json()).toEqual({ text: '明日の会議。', tidied: true });
    expect(seen).toEqual([asked]);
  });

  it('warms the tidier when a field gets the focus, with the client token only', async () => {
    let warmed = 0;
    current = setup(new FakeHarness(), {
      dictation: {
        tidy: async (request) => ({ text: request.text, tidied: false }),
        warm: () => {
          warmed += 1;
        },
      },
    });
    const warm = (headers: Record<string, string>) =>
      current?.app.request('/dictation/warm', { method: 'POST', headers });
    expect((await warm({ host: HOST }))?.status).toBe(401);
    expect(warmed).toBe(0);
    expect((await warm(clientHeaders()))?.status).toBe(204);
    expect(warmed).toBe(1);
  });

  it('gives the words back as they are without a tidier', async () => {
    current = setup(new FakeHarness());
    const ok = await tidyAsk(current, asked);
    expect(await ok.json()).toEqual({ text: asked.text, tidied: false });
  });
});

describe('every route needs the client token', () => {
  const open = new Set(['/health', '/mcp', OTEL_RELAY_PATH]);

  it('refuses each route that is not open to all without the token', async () => {
    current = setup(new FakeHarness());
    const routes = current.app.routes.filter((route) => route.method !== 'ALL' && !open.has(route.path));
    expect(routes.length).toBeGreaterThan(20);
    const answered = await Promise.all(
      routes.map(async ({ method, path }) => {
        const filled = path.replace(/:id\b/g, 'c1').replace(/:[A-Za-z]+/g, 'x');
        const res = await current!.app.request(filled, { method, headers: { host: HOST } });
        return `${method} ${path} ${res.status}`;
      }),
    );
    expect(answered.filter((line) => !line.endsWith(' 401'))).toEqual([]);
  });
});
