import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import { Conversations } from '../../wrapper/conversations.ts';
import { DebugSettings } from '../../wrapper/debug.ts';
import { BASE_INSTRUCTIONS } from '../../wrapper/instructions.ts';
import { MUTE_TOOL, REACTED } from '../../wrapper/mcp.ts';
import { serverInstructions } from '../../wrapper/server-instructions.ts';
import { MAX_WORDS } from '../../wrapper/vocabulary.ts';
const DESCRIPTION_MAX = 100;
const ARGUMENT_MAX = 60;

import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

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

function textOf(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((part) => part.text ?? '').join('');
}

function idOf(result: unknown): string {
  const id = /v-[0-9a-f]{8}/.exec(textOf(result))?.[0];
  if (!id) throw new Error(`no visual id in ${textOf(result)}`);
  return id;
}

describe('the jarvis MCP server', () => {
  async function started(options?: Parameters<typeof setup>[1]) {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => context.emit({ type: 'text-delta', turnId, text: 'Here.' });
    current = setup(harness, options);
    await current.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'hi', key: 'k1' }),
    });
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    return { s: current, harness, context, client: await connect(current, context.mcp.token) };
  }

  it('lists show_ui with the blocks schema, and the visual tools', async () => {
    const { client } = await started();
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      'close_visual',
      'close_window',
      'conversation_clear',
      'conversation_react',
      'extensions_list',
      'language_set',
      'list_windows',
      'mcp_server_remove',
      'mcp_server_set',
      'mcp_tool_allow',
      'mcp_tool_ask',
      'microphone_mute',
      'move_to_window',
      'plugin_add',
      'plugin_remove',
      'read_window',
      'settings_open',
      'settings_read',
      'show_ui',
      'show_visual',
      'skill_remove',
      'skill_set',
      'update_visual',
      'variable_remove',
      'variable_set',
      'visual_act',
      'visual_query',
      'visual_read',
      'vocabulary_list',
      'vocabulary_remove',
      'vocabulary_set',
      'voice_set',
    ]);
    const showUi = tools.find((tool) => tool.name === 'show_ui');
    expect(JSON.stringify(showUi?.inputSchema)).toContain('choices');
  });

  it('tells the model what its tools are and which skill says how to use them, and leaves out the Mac when it has no Mac tools', async () => {
    const { client } = await started();
    const instructions = client.getInstructions() ?? '';
    for (const word of [
      'show_ui',
      'show_visual',
      'conversation_react',
      'visual_read',
      'vocabulary_set',
      'extensions_list',
    ]) {
      expect(instructions).toContain(word);
    }
    expect(instructions).toContain('jarvis-screen');
    expect(instructions).toContain('jarvis-settings');
    expect(instructions).not.toContain('jarvis-mac');
    expect(serverInstructions({ browserMode: 'own' })).toContain('jarvis-mac');
  });

  it('keeps every tool and argument description to a phrase: how to use them is in the skills', async () => {
    const { client } = await started({
      control: {
        desktop: async () => ({ ok: true, data: {} }),
        browser: async () => ({ ok: true, data: null }),
        browserMode: 'separate',
        openUrl: async () => ({ ok: true, data: null }),
        policy: {
          look: 'allow',
          open: 'allow',
          visit: 'ask',
          arrange: 'allow',
          operate: 'ask',
          quit: 'ask',
          panel: 'allow',
        },
      },
      debug: (dir, store, conversations) => {
        const settings = new DebugSettings(store, { defaultRepo: dir, changed: () => conversations.refreshTools() });
        settings.setOn(true);
        return { settings, dataDir: dir };
      },
      works: true,
    });
    const { tools } = await client.listTools();
    expect(tools.some((tool) => tool.name === 'desktop_act')).toBe(true);
    expect(tools.some((tool) => tool.name === 'work_start')).toBe(true);
    expect(tools.some((tool) => tool.name === 'debug_restart')).toBe(true);
    for (const tool of tools) {
      expect(tool.description?.length ?? 0, tool.name).toBeLessThanOrEqual(DESCRIPTION_MAX);
      const properties = (tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      for (const [name, property] of Object.entries(properties)) {
        expect(property.description?.length ?? 0, `${tool.name}.${name}`).toBeLessThanOrEqual(ARGUMENT_MAX);
      }
    }
  });

  it('puts a reaction on the words of the turn in progress, in place of an answer in words', async () => {
    const { s, client } = await started();
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    const result = await client.callTool({ name: 'conversation_react', arguments: { emoji: '🙏' } });
    expect(textOf(result)).toBe(REACTED);
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'reaction', turnId, emoji: '🙏' });
    await client.callTool({ name: 'conversation_react', arguments: {} });
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'reaction', turnId, emoji: '👍' });
  });

  it('lets go of the words written after a reaction, so nothing is shown or read aloud', async () => {
    const { s, context, client } = await started();
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    await client.callTool({ name: 'conversation_react', arguments: { emoji: '🙏' } });
    context.emit({ type: 'text-delta', turnId, text: 'どういたしまして' });
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'turn-end'));
    expect(JSON.stringify(eventsOf(s.store, 'c1'))).not.toContain('どういたしまして');
  });

  it('opens a window only after words about it, so the sentence is read while the window fills', async () => {
    const harness = new FakeHarness();
    let turn = '';
    harness.onSend = (_context, turnId) => {
      turn = turnId;
    };
    current = setup(harness);
    const s = current;
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'hi', key: 'k1' }),
    });
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    const client = await connect(s, context.mcp.token);
    const ui = { blocks: [{ type: 'choices', options: ['はい', 'いいえ'] }] };
    for (const [name, args] of [
      ['show_ui', ui],
      ['show_visual', { title: '室温', html: '<p>x</p>' }],
    ] as const) {
      const refused = await client.callTool({ name, arguments: args });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('say your sentence about it first');
    }
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'ui' || event.type === 'visual')).toBe(false);
    context.emit({ type: 'text-delta', turnId: turn, text: ' ' });
    expect((await client.callTool({ name: 'show_ui', arguments: ui })).isError).toBe(true);
    context.emit({ type: 'text-delta', turnId: turn, text: 'どうしますか？' });
    expect((await client.callTool({ name: 'show_ui', arguments: ui })).isError).toBeFalsy();
  });

  it('takes one emoji only, and refuses a reaction with no turn to put it on', async () => {
    const { s, harness, context, client } = await started();
    for (const emoji of ['ok', '👍👍', '']) {
      const result = await client.callTool({ name: 'conversation_react', arguments: { emoji } });
      if (emoji === '') continue;
      expect((result as { isError?: boolean }).isError).toBe(true);
    }
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'reaction')).toEqual([
      { type: 'reaction', turnId: (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId, emoji: '👍' },
    ]);
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    harness.onSend = null;
    const late = await client.callTool({ name: 'conversation_react', arguments: { emoji: '👍' } });
    expect((late as { isError?: boolean }).isError).toBe(true);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'reaction')).toHaveLength(1);
  });

  it('asks the panel listening to mute once this reply has been read, never stored, and says so when none listens', async () => {
    const { s, client } = await started();
    const none = await client.callTool({ name: 'microphone_mute', arguments: {} });
    expect(textOf(none)).toContain('Could not mute');
    expect((none as { isError?: boolean }).isError).toBe(true);

    const heard: unknown[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => heard.push(event));
    try {
      const muted = await client.callTool({ name: 'microphone_mute', arguments: {} });
      expect(textOf(muted)).toContain('mutes once this reply has been read aloud');
      const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
      expect(heard).toEqual([{ type: 'mute', turnId }]);
    } finally {
      stop();
    }
    expect(s.store.events('c1', 0).some((event) => (event.type as string) === 'mute')).toBe(false);
    expect(BASE_INSTRUCTIONS).toContain(MUTE_TOOL);
  });

  it('clears the conversation once the reply ends, so the next message starts a fresh session', async () => {
    const { s, harness, context, client } = await started();
    const answers: (string | null)[] = [];
    void context
      .ask({ kind: 'question', question: 'どちら？', options: [{ id: 'a', label: 'A' }] })
      .then((choice) => answers.push(choice));
    expect(textOf(await client.callTool({ name: 'conversation_clear', arguments: {} }))).toContain('clears');
    expect(eventsOf(s.store, 'c1')).not.toContainEqual({ type: 'cleared' });
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    context.emit({ type: 'text-delta', turnId, text: '新しく始めます。' });
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').at(-1)?.type === 'cleared');
    expect(answers).toEqual([null]);
    expect(s.store.harnessSessionFor('c1', 'fake')).toBeNull();
    harness.onSend = null;
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'again', key: 'k2' }),
    });
    expect(harness.contexts).toHaveLength(2);
    expect(harness.contexts[1]?.resumeId).toBeNull();
  });

  it('clears before the words that stop the reply, which start the fresh conversation', async () => {
    const { s, harness, client } = await started();
    await client.callTool({ name: 'conversation_clear', arguments: {} });
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'next', key: 'k2' }),
    });
    const types = eventsOf(s.store, 'c1').map((event) => event.type);
    expect(types.slice(-4)).toEqual(['turn-end', 'cleared', 'turn-start', 'text-delta']);
    expect(harness.added).toEqual([]);
    expect(harness.contexts).toHaveLength(2);
    expect(harness.contexts[1]?.resumeId).toBeNull();
  });

  it('clears before words queued while the reply that asked was ending, so they never reach the old session', async () => {
    const harness = new FakeHarness();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.onSend = (_context, _turnId, text) => (text === 'hi' ? held : undefined);
    const s = setup(harness);
    current = s;
    const first = s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'hi', key: 'k1' }),
    });
    const context = await waitFor(() => harness.contexts[0]);
    const client = await connect(s, context.mcp.token);
    await client.callTool({ name: 'conversation_clear', arguments: {} });
    const keys: string[] = [];
    const take = s.store.takeMessage.bind(s.store);
    s.store.takeMessage = (conversationId, key) => {
      keys.push(key);
      return take(conversationId, key);
    };
    const second = s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'next', key: 'k2' }),
    });
    await waitFor(() => keys.includes('k2'));
    const turnId = await waitFor(() => (eventsOf(s.store, 'c1')[0] as { turnId?: string }).turnId);
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    release();
    await Promise.all([first, second]);
    await waitFor(() => harness.sent.includes('next'));
    const types = eventsOf(s.store, 'c1').map((event) => event.type);
    expect(types.slice(-3)).toEqual(['turn-end', 'cleared', 'turn-start']);
    expect(types.filter((type) => type === 'cleared')).toHaveLength(1);
    expect(harness.contexts).toHaveLength(2);
    expect(harness.contexts[1]?.resumeId).toBeNull();
  });

  it('clears when the reply that asked is cut off, and at once when no reply runs', async () => {
    const { s, client } = await started();
    await client.callTool({ name: 'conversation_clear', arguments: {} });
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders(), body: '{}' });
    await waitFor(() => eventsOf(s.store, 'c1').at(-1)?.type === 'cleared');
    await s.conversations.clearAfterTurn('c1');
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'cleared')).toHaveLength(2);
  });

  it('turns show_ui into a ui event of the turn in progress', async () => {
    const { s, client } = await started();
    const result = await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'choices', options: ['はい', 'いいえ'] }] },
    });
    expect(result.isError).toBeFalsy();
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    expect(eventsOf(s.store, 'c1')).toContainEqual({
      type: 'ui',
      turnId,
      blocks: [{ type: 'choices', options: ['はい', 'いいえ'] }],
      window: expect.stringMatching(/^u-[0-9a-f]{8}$/),
    });
  });

  it('shows one subject per window: a reply joins its own window, a named subject has its own', async () => {
    const { s, client } = await started();
    const first = await client.callTool({ name: 'show_visual', arguments: { title: '天気', html: '<p>晴</p>' } });
    const id = idOf(first);
    expect(textOf(first)).toContain(`window "${id}"`);
    const joined = await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['傘'] }] },
    });
    expect(textOf(joined)).toContain(`window "${id}"`);
    const budget = await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['家賃'] }], window: 'march-budget' },
    });
    expect(textOf(budget)).toContain('window "march-budget"');
    const next = await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['食費'] }] },
    });
    expect(textOf(next)).toContain('window "march-budget"');
    const bad = await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['x'] }], window: 'Not A Name' },
    });
    expect(bad.isError).toBe(true);
    await client.callTool({ name: 'update_visual', arguments: { id, html: '<p>雨</p>' } });
    const windows = eventsOf(s.store, 'c1').flatMap((event) =>
      event.type === 'ui' || event.type === 'visual' ? [event.window] : [],
    );
    expect(windows).toEqual([id, id, 'march-budget', 'march-budget', id]);
  });

  it('closes a window with everything in it, by the tool or when the owner closes it', async () => {
    const { s, client } = await started();
    const live: unknown[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type === 'close-window') live.push(event);
    });
    const id = idOf(
      await client.callTool({
        name: 'show_visual',
        arguments: { title: '天気', html: '<p>晴</p>', window: 'weather' },
      }),
    );
    const closed = await client.callTool({ name: 'close_window', arguments: { window: 'weather' } });
    expect(textOf(closed)).toBe('Closed.');
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'window-closed', window: 'weather' });
    expect(live).toEqual([{ type: 'close-window', window: 'weather' }]);
    expect((await client.callTool({ name: 'visual_read', arguments: { id } })).isError).toBe(true);
    expect(textOf(await client.callTool({ name: 'close_window', arguments: { window: 'weather' } }))).toContain(
      'no longer open',
    );

    await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['家賃'] }], window: 'budget' },
    });
    const close = (window: string) =>
      s.app.request(`/conversations/c1/windows/${window}/close`, { method: 'POST', headers: clientHeaders() });
    expect((await close('budget')).status).toBe(204);
    expect((await close('budget')).status).toBe(404);
    expect((await close('Bad_Name')).status).toBe(400);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'window-closed')).toHaveLength(2);
    const after = await client.callTool({ name: 'show_ui', arguments: { blocks: [{ type: 'list', items: ['x'] }] } });
    expect(textOf(after)).toMatch(/window "u-[0-9a-f]{8}"/);
    stop();
  });

  it('lists the windows and reads one, from what the conversation showed, the last changed one as "this"', async () => {
    const { s, client } = await started();
    expect(textOf(await client.callTool({ name: 'list_windows', arguments: {} }))).toBe('No window shows anything.');
    expect((await client.callTool({ name: 'read_window', arguments: {} })).isError).toBe(true);
    const weather = idOf(
      await client.callTool({
        name: 'show_visual',
        arguments: { title: '天気', html: '<p>晴</p>', window: 'weather' },
      }),
    );
    await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['家賃'] }], window: 'budget' },
    });
    const windowsNow = async () => {
      const answer = textOf(await client.callTool({ name: 'list_windows', arguments: {} }));
      return (
        JSON.parse(answer.slice(answer.indexOf('{'))) as {
          windows: { window: string; title: unknown; pieces: unknown[] }[];
        }
      ).windows;
    };
    expect(await windowsNow()).toEqual([
      { window: 'weather', title: '天気', pieces: [{ kind: 'visual', id: weather, title: '天気' }] },
      { window: 'budget', title: null, pieces: [{ kind: 'ui', blocks: ['list'] }] },
    ]);
    await client.callTool({
      name: 'update_visual',
      arguments: { id: weather, html: '<p>雨</p>', title: '明日の天気' },
    });
    expect((await windowsNow()).map((view) => [view.window, view.title])).toEqual([
      ['budget', null],
      ['weather', '明日の天気'],
    ]);

    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type !== 'visual-call') return;
      void s.app.request(`/conversations/c1/visual-calls/${event.callId}`, {
        method: 'POST',
        headers: clientHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ result: [{ ref: 'c1', component: 'meter', label: '降水確率', value: 80 }] }),
      });
    });
    const read = async (window?: string) => {
      const answer = textOf(await client.callTool({ name: 'read_window', arguments: window ? { window } : {} }));
      return JSON.parse(answer.slice(answer.indexOf('{'))) as unknown;
    };
    expect(await read()).toEqual({
      window: 'weather',
      title: '明日の天気',
      pieces: [
        {
          kind: 'visual',
          id: weather,
          title: '明日の天気',
          changes: [],
          components: [{ ref: 'c1', component: 'meter', label: '降水確率', value: 80 }],
        },
      ],
    });
    expect(await read('budget')).toEqual({
      window: 'budget',
      title: null,
      pieces: [{ kind: 'ui', blocks: [{ type: 'list', items: ['家賃'] }] }],
    });
    stop();
    const missing = await client.callTool({ name: 'read_window', arguments: { window: 'nothing-here' } });
    expect(missing.isError).toBe(true);

    await client.callTool({ name: 'close_visual', arguments: { id: weather } });
    expect((await windowsNow()).find((view) => view.window === 'weather')?.pieces).toEqual([]);
    await client.callTool({ name: 'close_window', arguments: { window: 'weather' } });
    expect((await windowsNow()).map((view) => view.window)).toEqual(['budget']);
  });

  it('moves a piece to another window, puts two windows together, and keeps the order things were shown', async () => {
    const { s, client } = await started();
    const weather = idOf(
      await client.callTool({
        name: 'show_visual',
        arguments: { title: '天気', html: '<p>晴</p>', window: 'weather' },
      }),
    );
    await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['傘'] }], window: 'todo' },
    });
    await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'list', items: ['洗濯'] }], window: 'weather' },
    });
    const windowsNow = () =>
      s.conversations.windows('c1').map((view) => [view.window, view.title, view.pieces.map((piece) => piece.kind)]);
    const move = async (args: Record<string, unknown>) => client.callTool({ name: 'move_to_window', arguments: args });

    expect(textOf(await move({ to: 'laundry', piece: 1 }))).toBe('Moved to the window "laundry".');
    expect(windowsNow()).toEqual([
      ['todo', null, ['ui']],
      ['weather', '天気', ['visual']],
      ['laundry', null, ['ui']],
    ]);
    expect(textOf(await move({ from: 'todo', to: 'weather' }))).toContain('Nothing was left in "todo", so it closed.');
    expect(windowsNow()).toEqual([
      ['laundry', null, ['ui']],
      ['weather', '天気', ['visual', 'ui']],
    ]);
    await move({ from: 'weather', to: 'laundry', piece: 0 });
    await client.callTool({ name: 'update_visual', arguments: { id: weather, html: '<p>雨</p>' } });
    expect(s.conversations.visualWindow('c1', weather)).toBe('laundry');
    expect(windowsNow()).toEqual([
      ['weather', null, ['ui']],
      ['laundry', '天気', ['visual', 'ui']],
    ]);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'moved')).toHaveLength(3);

    expect((await move({ from: 'nothing-here', to: 'weather' })).isError).toBe(true);
    expect((await move({ from: 'weather', to: 'laundry', piece: 5 })).isError).toBe(true);
    expect(textOf(await move({ from: 'weather', to: 'weather' }))).toContain('already');

    const fresh = new Conversations({ store: s.store, harness: new FakeHarness(), mcpUrl: 'http://127.0.0.1/mcp' });
    expect(fresh.windows('c1').map((view) => [view.window, view.pieces.length])).toEqual([
      ['weather', 1],
      ['laundry', 2],
    ]);
  });

  it('reads the windows back from the record after a restart', async () => {
    const { s, client } = await started();
    await client.callTool({ name: 'show_visual', arguments: { title: '天気', html: '<p>晴</p>', window: 'weather' } });
    await client.callTool({ name: 'show_ui', arguments: { blocks: [{ type: 'list', items: ['a'] }], window: 'todo' } });
    const fresh = new Conversations({
      store: s.store,
      harness: new FakeHarness(),
      mcpUrl: 'http://127.0.0.1/mcp',
    });
    expect(fresh.windows('c1').map((view) => [view.window, view.title, view.pieces.length])).toEqual([
      ['weather', '天気', 1],
      ['todo', null, 1],
    ]);
    const listed = await s.app.request('/conversations/c1/windows', { headers: clientHeaders() });
    expect(await listed.json()).toEqual({
      windows: [
        { window: 'weather', title: '天気' },
        { window: 'todo', title: null },
      ],
    });
  });

  it('lists every window shown, newest first, reopens a closed one from the record and deletes one for good', async () => {
    const { s, client } = await started();
    const live: unknown[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type === 'close-window') live.push(event);
    });
    const request = (path: string, method = 'POST') =>
      s.app.request(`/conversations/c1${path}`, { method, headers: clientHeaders() });
    const listed = async () =>
      ((await (await request('/listed-windows', 'GET')).json()) as { windows: unknown }).windows;
    await client.callTool({ name: 'show_visual', arguments: { title: '天気', html: '<p>晴</p>', window: 'weather' } });
    await client.callTool({ name: 'show_ui', arguments: { blocks: [{ type: 'list', items: ['a'] }], window: 'todo' } });
    await client.callTool({ name: 'show_ui', arguments: { blocks: [{ type: 'list', items: ['b'] }], window: 'gone' } });
    await client.callTool({ name: 'move_to_window', arguments: { from: 'gone', to: 'todo' } });
    expect((await request('/windows/weather/close')).status).toBe(204);
    expect(await listed()).toEqual([
      { window: 'todo', title: null, kind: 'ui', open: true },
      { window: 'weather', title: '天気', kind: 'visual', open: false },
    ]);

    expect((await request('/windows/weather/open')).status).toBe(204);
    expect(eventsOf(s.store, 'c1').at(-1)).toEqual(
      expect.objectContaining({ type: 'visual', turnId: null, title: '天気', html: '<p>晴</p>', window: 'weather' }),
    );
    expect(s.conversations.windowOpen('c1', 'weather')).toBe(true);
    expect((await request('/windows/weather/open')).status).toBe(204);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'visual')).toHaveLength(2);
    expect((await request('/windows/gone/open')).status).toBe(404);
    expect((await request('/windows/Bad_Name/open')).status).toBe(400);

    expect((await request('/windows/weather/delete')).status).toBe(204);
    expect(live).toEqual([{ type: 'close-window', window: 'weather' }]);
    expect(s.conversations.windowOpen('c1', 'weather')).toBe(false);
    await client.callTool({ name: 'close_window', arguments: { window: 'todo' } });
    expect((await request('/windows/todo/delete')).status).toBe(204);
    expect(live).toHaveLength(2);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'window-deleted')).toEqual([
      { type: 'window-deleted', window: 'weather' },
      { type: 'window-deleted', window: 'todo' },
    ]);
    expect(await listed()).toEqual([]);
    expect((await request('/windows/todo/delete')).status).toBe(404);
    expect((await request('/windows/todo/open')).status).toBe(404);
    stop();

    await client.callTool({ name: 'show_ui', arguments: { blocks: [{ type: 'list', items: ['c'] }], window: 'todo' } });
    const fresh = new Conversations({ store: s.store, harness: new FakeHarness(), mcpUrl: 'http://127.0.0.1/mcp' });
    expect(fresh.listedWindows('c1')).toEqual([{ window: 'todo', title: null, kind: 'ui', open: true }]);
  });

  it('refuses blocks that break the schema and draws nothing', async () => {
    const { s, client } = await started();
    const result = await client.callTool({
      name: 'show_ui',
      arguments: { blocks: [{ type: 'choices', options: [] }] },
    });
    expect(result.isError).toBe(true);
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'ui')).toBe(false);
  });

  it('turns show_visual into a visual event', async () => {
    const { s, client } = await started();
    const html = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const result = await client.callTool({ name: 'show_visual', arguments: { title: '円', html } });
    expect(result.isError).toBeFalsy();
    expect(eventsOf(s.store, 'c1')).toContainEqual(expect.objectContaining({ type: 'visual', title: '円', html }));
    const empty = await client.callTool({ name: 'show_visual', arguments: { title: '空', html: '' } });
    expect(empty.isError).toBe(true);
  });

  it('redraws and closes a visual by its id, and refuses ids it never showed', async () => {
    const { s, client } = await started();
    const shown = await client.callTool({ name: 'show_visual', arguments: { title: '円', html: '<p>1</p>' } });
    const id = idOf(shown);
    const updated = await client.callTool({ name: 'update_visual', arguments: { id, html: '<p>2</p>' } });
    expect(updated.isError).toBeFalsy();
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'visual')).toEqual([
      expect.objectContaining({ visualId: id, title: '円', html: '<p>1</p>' }),
      expect.objectContaining({ visualId: id, title: '円', html: '<p>2</p>' }),
    ]);
    await client.callTool({ name: 'close_visual', arguments: { id } });
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'visual-closed', visualId: id });
    const late = await client.callTool({ name: 'update_visual', arguments: { id, html: '<p>3</p>' } });
    expect(late.isError).toBe(true);
    const unknown = await client.callTool({ name: 'visual_read', arguments: { id: 'v-00000000' } });
    expect(unknown.isError).toBe(true);
  });

  it("reads and works a visual through the panel, with the owner's changes since the last read", async () => {
    const { s, client } = await started();
    const id = idOf(await client.callTool({ name: 'show_visual', arguments: { title: '室温', html: '<p>x</p>' } }));
    const calls: { callId: string; method: string; input: unknown }[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type !== 'visual-call' || event.visualId !== id) return;
      calls.push(event);
      const result =
        event.method === 'snapshot'
          ? [{ ref: 'c1', component: 'slider', label: '温度', value: 22, actions: ['setValue'] }]
          : { ok: true, steps: [{ step: 0, ref: 'c1' }], values: { 温度: 25 }, appeared: [] };
      void s.app.request(`/conversations/c1/visual-calls/${event.callId}`, {
        method: 'POST',
        headers: clientHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ result }),
      });
    });
    const posted = await s.app.request(`/conversations/c1/visuals/${id}/changes`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ changes: [{ ref: 'c1', key: 'value', value: 23, source: 'mouse' }] }),
    });
    expect(posted.status).toBe(204);

    const read = await client.callTool({ name: 'visual_read', arguments: { id } });
    expect(read.isError).toBeFalsy();
    expect(textOf(read)).toContain('"label":"温度"');
    expect(textOf(read)).toContain('"value":23');
    const again = await client.callTool({ name: 'visual_read', arguments: { id } });
    expect(textOf(again)).toContain('"changes":[]');

    const acted = await client.callTool({
      name: 'visual_act',
      arguments: { id, steps: [{ ref: 'c1', action: 'setValue', args: [25] }] },
    });
    expect(acted.isError).toBeFalsy();
    expect(calls.at(-1)).toMatchObject({
      method: 'act',
      input: { steps: [{ ref: 'c1', action: 'setValue', args: [25] }] },
    });
    stop();
    expect(eventsOf(s.store, 'c1').some((event) => (event.type as string) === 'visual-call')).toBe(false);
  });

  it('hands over many large changes across reads without losing any', async () => {
    const { s, client } = await started();
    const id = idOf(await client.callTool({ name: 'show_visual', arguments: { title: '室温', html: '<p>x</p>' } }));
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type !== 'visual-call') return;
      void s.app.request(`/conversations/c1/visual-calls/${event.callId}`, {
        method: 'POST',
        headers: clientHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ result: [{ ref: 'c1', component: 'text', value: 'y'.repeat(30_000) }] }),
      });
    });
    const sent = Array.from({ length: 30 }, (_, n) => ({ ref: 'c1', n, value: 'x'.repeat(2_000) }));
    const posted = await s.app.request(`/conversations/c1/visuals/${id}/changes`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ changes: sent }),
    });
    expect(posted.status).toBe(204);

    const seen: number[] = [];
    for (let read = 0; read < 10; read += 1) {
      const answer = textOf(await client.callTool({ name: 'visual_read', arguments: { id } }));
      const found = [...answer.matchAll(/"n":(\d+)/g)].map((match) => Number(match[1]));
      seen.push(...found);
      if (!answer.includes('"moreChanges"')) break;
      expect(answer).toMatch(/"moreChanges":"\d+ more not passed on yet: read again for them"/);
      expect(found.length).toBeGreaterThan(0);
    }
    stop();
    expect(seen).toEqual(sent.map((change) => change.n));
  });

  it('hands over a change too large for any read as a note naming its part, then the rest', async () => {
    const { s, client } = await started();
    const id = idOf(await client.callTool({ name: 'show_visual', arguments: { title: '室温', html: '<p>x</p>' } }));
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type !== 'visual-call') return;
      void s.app.request(`/conversations/c1/visual-calls/${event.callId}`, {
        method: 'POST',
        headers: clientHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ result: [] }),
      });
    });
    const changes = [
      { ref: 'memo', value: 'x'.repeat(25_000) },
      { ref: 'c1', value: 23 },
    ];
    await s.app.request(`/conversations/c1/visuals/${id}/changes`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ changes }),
    });
    const read = textOf(await client.callTool({ name: 'visual_read', arguments: { id } }));
    stop();
    expect(read).toContain('"ref":"memo"');
    expect(read).not.toContain('x'.repeat(100));
    expect(read).toContain('"value":23');
    expect(read).not.toContain('"moreChanges"');
  });

  it('tells Jarvis when no panel answers, and when the frame refuses a step', async () => {
    const { s, client } = await started();
    const id = idOf(await client.callTool({ name: 'show_visual', arguments: { title: '室温', html: '<p>x</p>' } }));
    const nobody = await client.callTool({ name: 'visual_read', arguments: { id } });
    expect(nobody.isError).toBe(true);
    expect(textOf(nobody)).toContain('panel is not open');

    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type !== 'visual-call') return;
      void s.app.request(`/conversations/c1/visual-calls/${event.callId}`, {
        method: 'POST',
        headers: clientHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ result: { ok: false, error: { step: 0, message: 'needs a person' } } }),
      });
    });
    const refused = await client.callTool({
      name: 'visual_act',
      arguments: { id, steps: [{ ref: '削除', action: 'press' }] },
    });
    stop();
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('needs a person');
  });

  it('takes no answer for a call that is not waiting, and no changes for a visual never shown', async () => {
    const { s } = await started();
    const answer = await s.app.request('/conversations/c1/visual-calls/nope', {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ result: 1 }),
    });
    expect(answer.status).toBe(404);
    const changes = await s.app.request('/conversations/c1/visuals/v-12345678/changes', {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ changes: [] }),
    });
    expect(changes.status).toBe(404);
  });

  it("asks on the conversation's card before operating the Mac, and acts once the owner allows", async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    const desktop: string[][] = [];
    current = setup(harness, {
      control: {
        desktop: async (args) => {
          desktop.push(args);
          return { ok: true, data: args[0] === 'permissions' ? { accessibility: { state: 'granted' } } : {} };
        },
        browser: async () => ({ ok: true, data: null }),
        browserMode: 'own',
        openUrl: async () => ({ ok: true, data: null }),
        policy: {
          look: 'allow',
          open: 'allow',
          visit: 'ask',
          arrange: 'allow',
          operate: 'ask',
          quit: 'ask',
          panel: 'allow',
        },
      },
    });
    const s = current;
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'hi', key: 'k1' }),
    });
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    const client = await connect(s, context.mcp.token);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['desktop_open', 'desktop_window', 'browser_call_tool']));

    const call = client.callTool({
      name: 'desktop_act',
      arguments: { action: 'click', ref: '@abc:e1', what: '保存ボタンを押す' },
    });
    const ask = await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'ask'));
    expect(ask.type === 'ask' && ask.question).toContain('保存ボタンを押す');
    expect(desktop.some((args) => args[0] === 'click')).toBe(false);
    const stored = s.store.events('c1', 0).find((event) => event.type === 'ask');
    if (stored?.type !== 'ask') throw new Error('no ask');
    await s.app.request(`/conversations/c1/answers/${stored.askId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: 'allow' }),
    });
    expect((await call).isError).toBeFalsy();
    expect(desktop).toContainEqual(['click', '@abc:e1']);
  });

  it('keeps its card open through talk, and acts only once the owner allows it', async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    const desktop: string[][] = [];
    current = setup(harness, {
      control: {
        desktop: async (args) => {
          desktop.push(args);
          return { ok: true, data: args[0] === 'permissions' ? { accessibility: { state: 'granted' } } : {} };
        },
        browser: async () => ({ ok: true, data: null }),
        browserMode: 'own',
        openUrl: async () => ({ ok: true, data: null }),
        policy: {
          look: 'allow',
          open: 'allow',
          visit: 'ask',
          arrange: 'allow',
          operate: 'ask',
          quit: 'ask',
          panel: 'allow',
        },
      },
    });
    const s = current;
    const send = (text: string, key: string) =>
      s.app.request('/conversations/c1/messages', {
        method: 'POST',
        headers: clientHeaders(),
        body: JSON.stringify({ text, key }),
      });
    await send('hi', 'k1');
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    const client = await connect(s, context.mcp.token);

    const call = client.callTool({
      name: 'desktop_act',
      arguments: { action: 'click', ref: '@abc:e1', what: '保存ボタンを押す' },
    });
    await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'ask'));
    const res = await send('それより今何時？', 'k2');
    expect(await res.json()).toMatchObject({ added: true });
    expect(harness.added).toEqual(['それより今何時？']);
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'ask-closed')).toBe(false);
    expect(desktop.some((args) => args[0] === 'click')).toBe(false);
    expect(await (await send('許可', 'k3')).json()).toMatchObject({ choice: 'allow' });
    expect((await call).isError).toBeFalsy();
    expect(desktop).toContainEqual(['click', '@abc:e1']);
    expect(harness.sent).toEqual(['hi']);
  });

  it('refuses the client token: only harness sessions may call it', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    await expect(connect(current, 'client-token-for-tests')).rejects.toThrow();
  });

  it('keeps the words speech recognition should hear right, and hands them to the voice', async () => {
    const { s, client } = await started();
    expect(textOf(await client.callTool({ name: 'vocabulary_list', arguments: {} }))).toBe('The vocabulary is empty.');
    expect(textOf(await client.callTool({ name: 'vocabulary_set', arguments: { word: '風土記' } }))).toBe(
      'Added "風土記".',
    );
    await client.callTool({ name: 'vocabulary_set', arguments: { word: 'Jarvis' } });
    expect(
      textOf(
        await client.callTool({
          name: 'vocabulary_set',
          arguments: {
            word: ' 風土記 ',
            readings: ['ふどき', 'フドキ', '風土記'],
            mistakes: ['不動機', '不動機', 'ふどき', '風土記'],
          },
        }),
      ),
    ).toBe('Fixed "風土記": its readings and mistakes are now only the ones given.');
    expect(textOf(await client.callTool({ name: 'vocabulary_list', arguments: {} }))).toBe(
      '風土記 | readings: ふどき, フドキ | mistakes: 不動機\nJarvis',
    );

    const bad = await client.callTool({ name: 'vocabulary_set', arguments: { word: '二行\nの言葉' } });
    expect(bad.isError).toBe(true);
    const missing = await client.callTool({ name: 'vocabulary_remove', arguments: { word: 'ない' } });
    expect(missing.isError).toBe(true);
    expect(textOf(await client.callTool({ name: 'vocabulary_remove', arguments: { word: 'Jarvis' } }))).toBe(
      'Removed "Jarvis".',
    );

    const response = await s.app.request('/vocabulary', { headers: clientHeaders() });
    expect(await response.json()).toEqual({
      words: [{ word: '風土記', readings: ['ふどき', 'フドキ'], mistakes: ['不動機'] }],
    });
    const refused = await s.app.request('/vocabulary', { headers: { host: HOST } });
    expect(refused.status).toBe(401);
  });

  it('keeps the vocabulary to its limit', async () => {
    const { s, client } = await started();
    for (let i = 0; i < MAX_WORDS; i++) s.store.setWord(`w${i}`, [], []);
    const full = await client.callTool({ name: 'vocabulary_set', arguments: { word: '新しい' } });
    expect(full.isError).toBe(true);
    const changed = await client.callTool({
      name: 'vocabulary_set',
      arguments: { word: 'w0', readings: ['だぶりゅー'] },
    });
    expect(changed.isError).toBeFalsy();
  });
});
