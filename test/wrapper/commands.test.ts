import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { Command } from '../../src/commands.ts';
import { Keychain } from '../../wrapper/keychain.ts';
import { Setup as OwnerSetup } from '../../wrapper/setup.ts';
import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

const SEND: Command = {
  id: 'send',
  name: '送信',
  description: '入力欄の文を送る。送信ボタンを押すのと同じ',
  on: true,
  action: { kind: 'send', key: 'return' },
};

const CALENDAR: Command = {
  id: 'c-calendar',
  name: 'カレンダー',
  description: '今日の予定を見たいとき',
  on: true,
  action: { kind: 'url', url: 'https://calendar.google.com/' },
};

function memoryStore() {
  const kept = new Map<string, string>();
  return {
    kept,
    store: {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    },
  };
}

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

async function started() {
  const harness = new FakeHarness();
  harness.onSend = (context, turnId) => context.emit({ type: 'text-delta', turnId, text: 'Here.' });
  current = setup(harness, {
    setup: (_dir, store) => ({
      setup: new OwnerSetup(store),
      keychain: new Keychain({ available: false, run: async () => 1 }),
      harness: 'claude-code',
    }),
  });
  await current.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text: 'hi', key: 'k1' }),
  });
  const context = harness.contexts[0];
  if (!context) throw new Error('no harness session');
  const s = current;
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${context.mcp.token}` } },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        request.headers.set('host', HOST);
        return await s.app.fetch(request);
      },
    }),
  );
  return { s, client };
}

async function commandsNow(s: Setup): Promise<unknown> {
  return ((await (await s.app.request('/settings', { headers: clientHeaders() })).json()) as { commands?: unknown })
    .commands;
}

function put(s: Setup, value: unknown) {
  return s.app.request('/settings/commands', {
    method: 'PUT',
    headers: clientHeaders(),
    body: JSON.stringify({ value }),
  });
}

async function answerCard(s: Setup, nth: number, choice: string) {
  const action = await waitFor(() => eventsOf(s.store, 'c1').filter((event) => event.type === 'action')[nth - 1]);
  if (action.type !== 'action') throw new Error('no action');
  await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ choice }),
  });
  return action;
}

describe('the dictation commands, kept as a setting', () => {
  it('reads the built-in send in the language picked until a list is kept, and the kept list after', () => {
    const { store } = memoryStore();
    const setupNow = new OwnerSetup(store);
    expect(setupNow.commands('ja')).toEqual([SEND]);
    expect(setupNow.commands('en')[0]).toMatchObject({ id: 'send', name: 'Send', on: true });
    setupNow.setCommands([SEND, CALENDAR]);
    expect(new OwnerSetup(store).commands('en')).toEqual([SEND, CALENDAR]);
  });

  it('falls back to the built-in send when what is kept no longer reads as a list', () => {
    const { kept, store } = memoryStore();
    const setupNow = new OwnerSetup(store);
    setupNow.setCommands([SEND, CALENDAR]);
    for (const bad of ['{not json', JSON.stringify([CALENDAR]), JSON.stringify({ commands: [] })]) {
      kept.set([...kept.keys()][0] ?? '', bad);
      expect(setupNow.commands('ja'), bad).toEqual([SEND]);
    }
  });

  it('is changed from the settings window without a card, and a bad list is refused with why', async () => {
    const { s } = await started();
    expect(await commandsNow(s)).toEqual([SEND]);
    const kept = await put(s, [{ ...SEND, on: false }, CALENDAR]);
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({ value: [{ ...SEND, on: false }, CALENDAR] });
    expect(await commandsNow(s)).toEqual([{ ...SEND, on: false }, CALENDAR]);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toEqual([]);

    const withoutSend = await put(s, [CALENDAR]);
    expect(withoutSend.status).toBe(400);
    expect(await withoutSend.json()).toEqual({ error: '組み込みの「送信」は消せません。送信する操作はこれだけです。' });
    const twice = await put(s, [SEND, CALENDAR, { ...CALENDAR, id: 'c-2' }]);
    expect(await twice.json()).toEqual({ error: '同じ名前のコマンドが二つあります。' });
    expect(await commandsNow(s)).toEqual([{ ...SEND, on: false }, CALENDAR]);
  });

  it('asks on the card before Jarvis changes the list, naming each command and where it goes', async () => {
    const { s, client } = await started();
    const list = [
      SEND,
      CALENDAR,
      { ...CALENDAR, id: 'c-slack', name: 'Slack', on: false, action: { kind: 'app', app: 'Slack' } },
    ];
    const denied = client.callTool({ name: 'setting_set', arguments: { setting: { key: 'commands', value: list } } });
    const card = await answerCard(s, 1, 'deny');
    expect((await denied).isError).toBe(true);
    expect(card.type === 'action' && card.detail).toBe(
      '送信: Enter\nカレンダー: https://calendar.google.com/\nSlack: Slack（オフ）',
    );
    expect(await commandsNow(s)).toEqual([SEND]);

    const allowed = client.callTool({ name: 'setting_set', arguments: { setting: { key: 'commands', value: list } } });
    await answerCard(s, 2, 'allow');
    expect((await allowed).isError).toBeFalsy();
    expect(await commandsNow(s)).toEqual(list);

    const refused = await client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'commands', value: [CALENDAR] } },
    });
    expect(refused.isError).toBe(true);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toHaveLength(2);
    await client.close();
  });
});
