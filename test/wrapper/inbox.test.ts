import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type InboxItem, inboxOrder, nextBack } from '../../src/inbox.ts';
import type { HarnessContext } from '../../wrapper/harness.ts';
import { Inbox } from '../../wrapper/inbox.ts';
import { Store } from '../../wrapper/store.ts';
import { WORK_ACTION_TIMEOUT_MS } from '../../wrapper/work.ts';
import { clientHeaders, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

let current: Setup | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await current?.cleanup();
  current = null;
});

const NOTE = "[Jarvis] Waiting in the user's inbox.";

function holding() {
  const harness = new FakeHarness();
  const turns: { context: HarnessContext; turnId: string }[] = [];
  harness.onSend = (context, turnId) => {
    turns.push({ context, turnId });
  };
  current = setup(harness, { inbox: true });
  const s = current;
  const inbox = s.inbox as Inbox;
  const say = async (text: string, key: string, more: Record<string, unknown> = {}) => {
    const response = await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text, key, ...more }),
    });
    expect(response.status).toBe(202);
  };
  const end = () => {
    const last = turns.at(-1);
    if (!last) throw new Error('no turn to end');
    last.context.emit({ type: 'turn-end', turnId: last.turnId, reason: 'completed' });
  };
  return { s, harness, inbox, say, end, turns };
}

async function connect(s: Setup, token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('host', HOST);
      return await s.app.fetch(request);
    },
  });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { text?: string }[];
    isError?: boolean;
  };
  return { text: result.content.map((part) => part.text ?? '').join(''), error: result.isError === true };
}

describe('the inbox', () => {
  it('keeps its items across a restart and folds an item into the one that replaces it', () => {
    const { s, inbox } = holding();
    const first = inbox.put({ kind: 'report', title: 'Morning briefing', body: 'Rain later.', key: 'schedule:s1' });
    const task = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    const second = inbox.put({ kind: 'report', title: 'Morning briefing', body: 'Sunny.', key: 'schedule:s1' });

    const again = new Inbox({ store: new Store(join(s.dir, 'jarvis.sqlite')) });

    expect(again.list().map((item) => [item.id, item.body, item.folded])).toEqual([
      [second.id, 'Sunny.', 1],
      [task.id, '', 0],
    ]);
    expect(again.get(first.id)).toBeNull();
  });

  it('puts what is put off last, then orders by kind and newest first', () => {
    const now = Date.parse('2026-12-07T09:00:00Z');
    const item = (id: string, kind: InboxItem['kind'], at: string, laterUntil: string | null = null): InboxItem => ({
      id,
      kind,
      title: id,
      body: '',
      at,
      laterUntil,
      folded: 0,
      key: null,
    });
    const items = [
      item('task', 'task', '2026-12-07T08:00:00Z'),
      item('old-report', 'report', '2026-12-06T07:00:00Z'),
      item('later-missed', 'missed', '2026-12-07T08:30:00Z', '2026-12-07T12:00:00Z'),
      item('report', 'report', '2026-12-07T07:00:00Z'),
      item('board', 'board', '2026-12-05T07:00:00Z'),
      item('missed', 'missed', '2026-12-04T07:00:00Z'),
      item('back-again', 'task', '2026-12-07T08:40:00Z', '2026-12-07T08:50:00Z'),
    ];
    expect(inboxOrder(items, now).map((it) => it.id)).toEqual([
      'missed',
      'board',
      'report',
      'old-report',
      'back-again',
      'task',
      'later-missed',
    ]);
  });

  it('tells the conversation what waits when the user speaks, once a conversation, and again after it is cleared', async () => {
    const { s, harness, inbox, say, end } = holding();
    const briefing = inbox.put({ kind: 'report', title: 'Morning briefing', body: 'Rain after noon.' });

    await say('おはよう', 'k1');
    end();
    const later = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    await say('ありがとう', 'k2');
    end();
    await s.conversations.clear('c1');
    await say('こんにちは', 'k3');

    expect(harness.sent[0]).toContain('おはよう');
    expect(harness.sent[0]).toContain(NOTE);
    expect(harness.sent[0]).toContain(`${briefing.id} (the result of a scheduled run;`);
    expect(harness.sent[0]).toContain('Rain after noon.');
    expect(harness.sent[1]).toBe('ありがとう');
    expect(harness.sent[2]).toContain(briefing.id);
    expect(harness.sent[2]).toContain(later.id);
    const turn = s.store.events('c1', 0).find((event) => event.type === 'turn-start');
    expect(turn).toMatchObject({ text: 'おはよう' });
  });

  it('wakes the panel when the first item put off comes back', () => {
    const now = Date.parse('2026-12-07T09:00:00Z');
    const back = [
      { laterUntil: '2026-12-07T12:00:00Z' },
      { laterUntil: '2026-12-07T10:00:00Z' },
      { laterUntil: '2026-12-07T08:00:00Z' },
      { laterUntil: null },
    ];
    expect(nextBack(back, now)).toBe(Date.parse('2026-12-07T10:00:00Z'));
    expect(nextBack([{ laterUntil: '2026-12-07T08:00:00Z' }], now)).toBeNull();
  });

  it('tells the conversation of work stopped on a question even when nothing else waits', async () => {
    const { s, harness, say } = holding();
    s.conversations.workToken('c1', 'w1');
    void s.conversations.actionForWork('c1', 'w1', {
      kind: 'permission',
      question: 'メールを送りますか？',
      options: [{ id: 'allow', label: '許可' }],
    });

    await say('おはよう', 'k1');

    expect(harness.sent[0]).toContain(NOTE);
    expect(harness.sent[0]).toContain('Work is stopped until the user answers on the card: "メールを送りますか？"');
  });

  it('leaves what was put off out of what it tells', async () => {
    const { harness, inbox, say } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    inbox.later(item.id, 60);

    await say('おはよう', 'k1');

    expect(harness.sent[0]).toBe('おはよう');
  });

  it('closes an item only once the user has reacted to it in a later turn, never in the turn it was told', async () => {
    const { s, inbox, say, end, turns } = holding();
    const item = inbox.put({ kind: 'board', title: '@ana · design', body: 'Which logo?', key: 'board:t1' });

    await say('おはよう', 'k1');
    const client = await connect(s, (turns[0] as { context: HarnessContext }).context.mcp.token);
    const early = await call(client, 'inbox_done', { id: item.id });
    end();
    await say('それは済んだ', 'k2');
    const done = await call(client, 'inbox_done', { id: item.id });

    expect(early.error).toBe(true);
    expect(early.text).toContain('has not heard of');
    expect(done).toEqual({ text: `Closed ${item.id}.`, error: false });
    expect(inbox.list()).toEqual([]);
  });

  it('counts an item read whole or just added as told in this turn', async () => {
    const { s, inbox, say, turns } = holding();
    await say('おはよう', 'k1');
    const client = await connect(s, (turns[0] as { context: HarnessContext }).context.mcp.token);
    const board = inbox.put({ kind: 'board', title: '@ana · design', body: 'Which logo?' });

    await call(client, 'inbox_read', { id: board.id });
    const readThenDone = await call(client, 'inbox_done', { id: board.id });
    const added = await call(client, 'inbox_add', { title: '歯医者に電話' });
    const task = inbox.list().find((item) => item.kind === 'task') as InboxItem;
    const addedThenDone = await call(client, 'inbox_done', { id: task.id });

    expect(readThenDone.error).toBe(true);
    expect(added.error).toBe(false);
    expect(addedThenDone.error).toBe(true);
    expect(inbox.list()).toHaveLength(2);
  });

  it('tells what waits when the user first speaks into a turn already running', async () => {
    const { s, harness, inbox, turns } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    void s.conversations.report('c1', { board: 't9' }, 'On the Vercel board, someone wrote.', () => true);
    await waitFor(() => turns.length === 1);

    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'ちょっと待って', key: 'k1' }),
    });

    expect(harness.added[0]).toContain('ちょっと待って');
    expect(harness.added[0]).toContain(item.id);
    expect(s.store.events('c1', 0).find((event) => event.type === 'turn-add')).toMatchObject({
      text: 'ちょっと待って',
    });
  });

  it('gives the card shown with words added to a running turn, and counts it as told there', async () => {
    const { s, harness, inbox, say, turns } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    await say('おはよう', 'k1');
    await say('それは済んだ', 'k2', { card: { kind: 'inbox', id: item.id } });
    const client = await connect(s, (turns[0] as { context: HarnessContext }).context.mcp.token);

    expect(turns).toHaveLength(1);
    expect(harness.added.at(-1)).toMatch(
      /^それは済んだ\n\n\[Jarvis\] The user has this inbox item open beside the list/,
    );
    expect(await call(client, 'inbox_done', { id: item.id })).toEqual({ text: `Closed ${item.id}.`, error: false });
  });

  it('closes nothing the user was never told of', async () => {
    const { s, inbox, say, end, turns } = holding();
    await say('おはよう', 'k1');
    end();
    const late = inbox.put({ kind: 'board', title: '@ana · design', body: 'Which logo?' });
    await say('それは済んだ', 'k2');
    const client = await connect(s, (turns[1] as { context: HarnessContext }).context.mcp.token);

    const refused = await call(client, 'inbox_done', { id: late.id });

    expect(refused.error).toBe(true);
    expect(inbox.list().map((item) => item.id)).toEqual([late.id]);
  });

  it("keeps another conversation's same-turn hold when one puts an item off", () => {
    const { inbox } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    const a = { conversationId: 'a', epoch: '', turnId: 'ta' };
    const b = { conversationId: 'b', epoch: '', turnId: 'tb' };
    inbox.tellOne(item.id, a);
    inbox.tellOne(item.id, b);

    inbox.later(item.id, 30);

    expect(inbox.toldBefore(item.id, a)).toBe(false);
    expect(inbox.toldBefore(item.id, { ...a, turnId: 'ta2' })).toBe(true);
    expect(inbox.digest({ ...a, turnId: 'ta3' })).toBeNull();
  });

  it('tells what waits on the next turn when the harness turned the words down', async () => {
    const { s, harness, inbox, turns } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    void s.conversations.report('c1', { board: 't9' }, 'On the Vercel board, someone wrote.', () => true);
    await waitFor(() => turns.length === 1);
    harness.canAdd = false;

    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'ちょっと待って', key: 'k1' }),
    });

    expect(harness.sent.at(-1)).toContain('ちょっと待って');
    expect(harness.sent.at(-1)).toContain(item.id);
  });

  it('tells what waits again when the harness failed to take the turn it was in', async () => {
    const { harness, inbox, say, end, turns } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    let fail = true;
    harness.onSend = (context, turnId) => {
      if (fail) throw new Error('harness gone');
      turns.push({ context, turnId });
    };
    await say('おはよう', 'k1');
    fail = false;

    await say('もう一度', 'k2');
    end();

    expect(harness.sent).toHaveLength(2);
    expect(harness.sent[0]).toContain(item.id);
    expect(harness.sent[1]).toContain(item.id);
  });

  it('lets no turn the user did not speak in close or put off an item', async () => {
    const { s, inbox, say, end, turns } = holding();
    const item = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    await say('おはよう', 'k1');
    end();

    void s.conversations.report('c1', { board: 't9' }, 'On the Vercel board, someone wrote.', () => true);
    await waitFor(() => turns.length === 2);
    const client = await connect(s, (turns[0] as { context: HarnessContext }).context.mcp.token);
    const refused = await call(client, 'inbox_later', { id: item.id });

    expect(refused.error).toBe(true);
    expect(refused.text).toContain('Only the user');
    expect(inbox.list().map((it) => it.id)).toEqual([item.id]);
  });

  it('keeps a task the user puts off, and lists what waits', async () => {
    const { s, inbox, say, turns } = holding();
    await say('歯医者は後で', 'k1');
    const client = await connect(s, (turns[0] as { context: HarnessContext }).context.mcp.token);

    const added = await call(client, 'inbox_add', { title: '歯医者に電話', body: '予約の変更' });
    const listed = await call(client, 'inbox_list');

    const [item] = inbox.list();
    expect(item).toMatchObject({ kind: 'task', title: '歯医者に電話', body: '予約の変更' });
    expect(added.text).toContain((item as InboxItem).id);
    expect(listed.text).toContain('a task the user put off');
    expect(listed.text).toContain('歯医者に電話');
  });

  it('keeps a question unattended work asked as missed when nobody answers in time', async () => {
    const { s, inbox } = holding();
    s.conversations.workToken('c1', 'w1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const asked = s.conversations.actionForWork('c1', 'w1', {
      kind: 'permission',
      question: 'メールを送りますか？',
      options: [{ id: 'allow', label: '許可' }],
      detail: 'to: ana@example.com',
    });
    vi.advanceTimersByTime(WORK_ACTION_TIMEOUT_MS);

    expect(await asked).toEqual({ choice: null });
    expect(inbox.list()).toMatchObject([
      { kind: 'missed', title: 'メールを送りますか？', body: 'to: ana@example.com', key: 'work:w1' },
    ]);
  });

  it('gives Jarvis the item shown beside the list with the words, and where a reply to it goes', async () => {
    const { harness, inbox, say, end } = holding();
    const board = inbox.put({ kind: 'board', title: '@ana · design', body: 'Which logo?', key: 'board:msg_t1' });
    const missed = inbox.put({ kind: 'missed', title: 'Send it?', body: '', key: 'work:0a1b2c3d' });
    const task = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });

    await say('Bにして', 'k1', { card: { kind: 'inbox', id: board.id } });
    end();
    await say('送っていいよ', 'k2', { card: { kind: 'inbox', id: missed.id } });
    end();
    await say('明日やる', 'k3', { card: { kind: 'inbox', id: task.id } });
    end();
    await say('ありがとう', 'k4', { card: null });

    const [first, second, third, fourth] = harness.sent;
    expect(first).toMatch(/^Bにして\n\n\[Jarvis\] The user has this inbox item open beside the list/);
    expect(first).toContain('Which logo?');
    expect(first).toContain('A reply goes to the board thread msg_t1: write it there with board_post.');
    expect(second).toContain('An answer goes to the work 0a1b2c3d with work_send');
    expect(third).toContain('Nothing waits for a reply to it');
    expect(fourth).toBe('ありがとう');
  });

  it('counts an item shown beside the list as told, so the user can close it in the turn they speak', async () => {
    const { s, inbox, say, turns, harness } = holding();
    const shown = inbox.put({ kind: 'task', title: 'Call the dentist', body: '' });
    const spoken = inbox.put({ kind: 'task', title: 'Pay the rent', body: '' });
    const seen = (id: string) =>
      s.app.request('/conversations/c1/seen', {
        method: 'POST',
        headers: clientHeaders(),
        body: JSON.stringify({ inbox: id }),
      });

    expect((await seen(shown.id)).status).toBe(204);
    expect((await seen('i-00000000')).status).toBe(404);
    expect((await seen('nope')).status).toBe(400);
    await say('歯医者は済んだ', 'k1', { card: { kind: 'inbox', id: spoken.id } });
    const client = await connect(s, (turns[0] as { context: HarnessContext }).context.mcp.token);

    expect(harness.sent[0]).not.toContain(NOTE);
    expect(await call(client, 'inbox_done', { id: shown.id })).toEqual({ text: `Closed ${shown.id}.`, error: false });
    expect(await call(client, 'inbox_done', { id: spoken.id })).toEqual({ text: `Closed ${spoken.id}.`, error: false });
  });

  it('lets the owner close and put off items from the app', async () => {
    const { s, inbox } = holding();
    const done = inbox.put({ kind: 'task', title: 'A', body: '' });
    const later = inbox.put({ kind: 'task', title: 'B', body: '' });

    const listed = await s.app.request('/inbox', { headers: clientHeaders() });
    const closed = await s.app.request(`/inbox/${done.id}/done`, { method: 'POST', headers: clientHeaders() });
    const putOff = await s.app.request(`/inbox/${later.id}/later`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ minutes: 30 }),
    });
    const missing = await s.app.request('/inbox/i-00000000/done', { method: 'POST', headers: clientHeaders() });
    const anonymous = await s.app.request('/inbox', { headers: { host: HOST } });

    expect(((await listed.json()) as { items: InboxItem[] }).items).toHaveLength(2);
    expect(closed.status).toBe(200);
    expect(putOff.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(anonymous.status).toBe(401);
    expect(inbox.list()).toMatchObject([{ id: later.id, laterUntil: expect.any(String) }]);
  });
});
