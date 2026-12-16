import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { DriverTools } from '../../wrapper/control/cua.ts';
import { DEFAULT_POLICY } from '../../wrapper/control/policy.ts';
import { DebugSettings } from '../../wrapper/debug.ts';
import { BASE_INSTRUCTIONS } from '../../wrapper/instructions.ts';
import { MUTE_TOOL, REACTED } from '../../wrapper/mcp.ts';
import { serverInstructions } from '../../wrapper/server-instructions.ts';
import { MAX_WORDS } from '../../wrapper/vocabulary.ts';
const DESCRIPTION_MAX = 100;
const ARGUMENT_MAX = 60;

import {
  clientHeaders,
  CUA_TOOLS,
  eventsOf,
  fakeDriver,
  FakeHarness,
  HOST,
  type Setup,
  setup,
  waitFor,
} from './helpers.ts';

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

function frameIdOf(s: Setup): string {
  const frame = eventsOf(s.store, 'c1').findLast((event) => event.type === 'frame');
  if (frame?.type !== 'frame') throw new Error('no frame shown');
  return frame.frameId;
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

  it('lists the frame tools, and no show_ui', async () => {
    const { client } = await started();
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      'conversation_clear',
      'conversation_compact',
      'conversation_react',
      'extensions_list',
      'frame_add',
      'mcp_server_remove',
      'mcp_server_set',
      'mcp_server_sign_in',
      'mcp_server_sign_out',
      'mcp_tool_allow',
      'mcp_tool_ask',
      'microphone_mute',
      'plugin_add',
      'plugin_remove',
      'secret_remove',
      'secret_set',
      'setting_set',
      'settings_open',
      'settings_read',
      'skill_remove',
      'skill_set',
      'vocabulary_list',
      'vocabulary_remove',
      'vocabulary_set',
    ]);
  });

  it('tells the model what its tools are and which skill says how to use them, and leaves out the Mac when it has no Mac tools', async () => {
    const { client } = await started();
    const instructions = client.getInstructions() ?? '';
    for (const word of ['frame_add', 'conversation_react', 'vocabulary_set', 'extensions_list']) {
      expect(instructions).toContain(word);
    }
    expect(instructions).toContain('jarvis-screen');
    expect(instructions).toContain('jarvis-settings');
    expect(instructions).not.toContain('jarvis-mac');
    expect(serverInstructions(true)).toContain('jarvis-mac');
  });

  it('keeps every tool and argument description to a phrase: how to use them is in the skills', async () => {
    const { client } = await started({
      control: {
        driver: fakeDriver(),
        openUrl: async () => ({ ok: true, data: null }),
        quitApp: async () => ({ ok: true, data: null }),
        ownPids: [],
        policy: {
          look: 'allow',
          open: 'allow',
          visit: 'ask',
          arrange: 'allow',
          operate: 'ask',
          quit: 'ask',
          panel: 'allow',
          rewrite: 'allow',
        },
      },
      debug: (dir, store, conversations) => {
        const settings = new DebugSettings(store, { defaultRepo: dir, changed: () => conversations.refreshTools() });
        settings.setOn(true);
        return { settings, dataDir: dir };
      },
      works: true,
      inbox: true,
      schedules: true,
    });
    const { tools } = await client.listTools();
    expect(tools.some((tool) => tool.name === 'mac_run_steps')).toBe(true);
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

  it('answers the tools that are not the Mac’s while Cua Driver is still starting', async () => {
    let listed: (tools: DriverTools) => void = () => {};
    const starting = new Promise<DriverTools>((resolve) => {
      listed = resolve;
    });
    const { client } = await started({
      control: {
        driver: { ...fakeDriver(), tools: () => starting },
        openUrl: async () => ({ ok: true, data: null }),
        quitApp: async () => ({ ok: true, data: null }),
        ownPids: [],
        policy: DEFAULT_POLICY,
      },
    });
    const reacted = await client.callTool({ name: 'conversation_react', arguments: { emoji: '🙏' } });
    expect(textOf(reacted)).toBe(REACTED);
    const list = client.listTools();
    listed({ ok: true, tools: CUA_TOOLS });
    expect((await list).tools.some((tool) => tool.name === 'mac_click')).toBe(true);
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

  it('lets go of the words written after a reaction, so nothing is shown', async () => {
    const { s, context, client } = await started();
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    await client.callTool({ name: 'conversation_react', arguments: { emoji: '🙏' } });
    context.emit({ type: 'text-delta', turnId, text: 'どういたしまして' });
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'turn-end'));
    expect(JSON.stringify(eventsOf(s.store, 'c1'))).not.toContain('どういたしまして');
  });

  it('shows a frame only after words about it, so the sentence comes first', async () => {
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
    const frame = { title: '室温', html: '<p>x</p>' };
    const refused = await client.callTool({ name: 'frame_add', arguments: frame });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('write your sentence about it first');
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'frame')).toBe(false);
    context.emit({ type: 'text-delta', turnId: turn, text: ' ' });
    expect((await client.callTool({ name: 'frame_add', arguments: frame })).isError).toBe(true);
    context.emit({ type: 'text-delta', turnId: turn, text: 'どうしますか？' });
    expect((await client.callTool({ name: 'frame_add', arguments: frame })).isError).toBeFalsy();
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

  it('asks the panel listening to mute once this reply ends, never stored, and says so when none listens', async () => {
    const { s, client } = await started();
    const none = await client.callTool({ name: 'microphone_mute', arguments: {} });
    expect(textOf(none)).toContain('Could not mute');
    expect((none as { isError?: boolean }).isError).toBe(true);

    const heard: unknown[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => heard.push(event));
    try {
      const muted = await client.callTool({ name: 'microphone_mute', arguments: {} });
      expect(textOf(muted)).toContain('mutes once this reply ends');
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
      .action({ kind: 'question', question: 'どちら？', options: [{ id: 'a', label: 'A' }] })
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

  it('compacts the conversation once the reply ends, and the next message goes on in the same session', async () => {
    const { s, harness, context, client } = await started();
    const said = textOf(await client.callTool({ name: 'conversation_compact', arguments: {} }));
    expect(said).toContain('compacted');
    expect(harness.compacted).toBe(0);
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => harness.compacted === 1);
    harness.onSend = null;
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'again', key: 'k2' }),
    });
    expect(harness.sent).toEqual(['hi', 'again']);
    expect(harness.contexts).toHaveLength(1);
    expect(eventsOf(s.store, 'c1').map((event) => event.type)).not.toContain('cleared');
    expect(harness.compacted).toBe(1);
  });

  it('does not compact when the reply that asked is cut off, or stopped by the next words', async () => {
    const { s, harness, client } = await started();
    await client.callTool({ name: 'conversation_compact', arguments: {} });
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders(), body: '{}' });
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'next', key: 'k2' }),
    });
    await client.callTool({ name: 'conversation_compact', arguments: {} });
    harness.canAdd = false;
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'stop, do this instead', key: 'k3' }),
    });
    const last = eventsOf(s.store, 'c1').findLast((event) => event.type === 'turn-start') as { turnId: string };
    harness.contexts[0]?.emit({ type: 'turn-end', turnId: last.turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').at(-1)?.type === 'turn-end');
    expect(harness.compacted).toBe(0);
  });

  it('compacts only in a turn the user spoke in, not one a report started', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => context.emit({ type: 'text-delta', turnId, text: 'Done.' });
    const s = setup(harness);
    current = s;
    expect(await s.conversations.report('c1', { work: 'w1' }, 'The work is done.', () => true)).toBe(true);
    const context = await waitFor(() => harness.contexts[0]);
    const client = await connect(s, context.mcp.token);
    const refused = textOf(await client.callTool({ name: 'conversation_compact', arguments: {} }));
    expect(refused).toContain('Not compacted');
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'compress it', key: 'k1' }),
    });
    expect(harness.added).toEqual(['compress it']);
    expect(textOf(await client.callTool({ name: 'conversation_compact', arguments: {} }))).not.toContain('Not');
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => harness.compacted === 1);
  });

  it('does not promise to compact when the same reply already clears the conversation', async () => {
    const { s, harness, context, client } = await started();
    await client.callTool({ name: 'conversation_clear', arguments: {} });
    expect(textOf(await client.callTool({ name: 'conversation_compact', arguments: {} }))).toContain('clears');
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').at(-1)?.type === 'cleared');
    expect(harness.compacted).toBe(0);
  });

  it('tells the user when the conversation could not be compacted', async () => {
    const { s, harness, context, client } = await started();
    harness.compacts = false;
    await client.callTool({ name: 'conversation_compact', arguments: {} });
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').at(-1)?.type === 'notice');
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({
      type: 'notice',
      kind: 'failed',
      message: s.conversations.words().notice.couldNotCompact,
    });
  });

  it('shows a frame under the reply, keeps its html apart and puts a light record in the conversation', async () => {
    const { s, client } = await started();
    const html = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const result = await client.callTool({ name: 'frame_add', arguments: { title: '円', html } });
    expect(result.isError).toBeFalsy();
    const id = frameIdOf(s);
    expect(eventsOf(s.store, 'c1')).toContainEqual(
      expect.objectContaining({ type: 'frame', frameId: id, title: '円' }),
    );
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'frame' && 'html' in event)).toBe(false);
    const read = await s.app.request(`/conversations/c1/frames/${id}`, { headers: clientHeaders() });
    expect(await read.json()).toEqual({ title: '円', html });
    const unknown = await s.app.request('/conversations/c1/frames/f-00000000', { headers: clientHeaders() });
    expect(unknown.status).toBe(404);
    const malformed = await s.app.request('/conversations/c1/frames/space-weather', { headers: clientHeaders() });
    expect(malformed.status).toBe(404);
    const elsewhere = await s.app.request(`/conversations/c2/frames/${id}`, { headers: clientHeaders() });
    expect(elsewhere.status).toBe(404);
    const empty = await client.callTool({ name: 'frame_add', arguments: { title: '空', html: '' } });
    expect(empty.isError).toBe(true);
  });

  it('forgets the frames of a conversation when it is cleared', async () => {
    const { s, client } = await started();
    await client.callTool({ name: 'frame_add', arguments: { title: '円', html: '<p>円</p>' } });
    const id = frameIdOf(s);
    await s.conversations.clear('c1');
    const read = await s.app.request(`/conversations/c1/frames/${id}`, { headers: clientHeaders() });
    expect(read.status).toBe(404);
  });

  it('keeps the hosts a frame may fetch from, and fetches only for a frame it showed', async () => {
    const { s, client } = await started();
    await client.callTool({
      name: 'frame_add',
      arguments: { title: 'Cloudflare', html: '<button>Reload</button>', hosts: ['api.cloudflare.com'] },
    });
    const id = frameIdOf(s);
    expect(s.frames.get('c1', id)?.hosts).toEqual(['api.cloudflare.com']);
    const fetchAt = (frameId: string, url: string) =>
      s.app.request(`/conversations/c1/frames/${frameId}/fetch`, {
        method: 'POST',
        headers: { ...clientHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ url, method: 'GET', headers: {} }),
      });
    expect((await fetchAt('f-00000000', 'https://api.cloudflare.com/x')).status).toBe(404);
    expect(await (await fetchAt(id, 'https://example.com/x')).json()).toMatchObject({ ok: false });
  });

  it('asks about a frame’s fetch on a card of its own, after the turn has ended', async () => {
    const { s, client, context } = await started();
    await client.callTool({
      name: 'frame_add',
      arguments: { title: 'API', html: '<p>x</p>', hosts: ['api.example.com'] },
    });
    const id = frameIdOf(s);
    const turn = eventsOf(s.store, 'c1').find((event) => 'turnId' in event && typeof event.turnId === 'string');
    if (!turn || !('turnId' in turn) || typeof turn.turnId !== 'string') throw new Error('no turn');
    context.emit({ type: 'turn-end', turnId: turn.turnId, reason: 'completed' });
    await waitFor(() => eventsOf(s.store, 'c1').some((event) => event.type === 'turn-end'));
    const fetched = s.app.request(`/conversations/c1/frames/${id}/fetch`, {
      method: 'POST',
      headers: { ...clientHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://api.example.com/graphql', method: 'POST', headers: {}, body: '{}' }),
    });
    const asked = await waitFor(() =>
      eventsOf(s.store, 'c1').find((event) => event.type === 'action' && event.turnId === null),
    );
    if (asked.type !== 'action') throw new Error('not an action');
    expect(asked.question).not.toMatch(/図|frame/);
    const answered = await s.app.request(`/conversations/c1/answers/${asked.actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: 'deny' }),
    });
    expect(answered.status).toBe(204);
    expect(await (await fetched).json()).toMatchObject({ ok: false });
  });

  it("asks on the conversation's card before operating the Mac, and acts once the owner allows", async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    const driver = fakeDriver();
    current = setup(harness, {
      control: {
        driver,
        openUrl: async () => ({ ok: true, data: null }),
        quitApp: async () => ({ ok: true, data: null }),
        ownPids: [],
        policy: {
          look: 'allow',
          open: 'allow',
          visit: 'ask',
          arrange: 'allow',
          operate: 'ask',
          quit: 'ask',
          panel: 'allow',
          rewrite: 'allow',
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
    expect(names).toEqual(
      expect.arrayContaining([
        'open_url',
        'mac_launch_app',
        'mac_set_window_frame',
        'mac_browser_click',
        'mac_app_quit',
      ]),
    );

    const call = client.callTool({
      name: 'mac_click',
      arguments: { pid: 501, window_id: 7, element_token: 's0000002a:3', what: '保存ボタンを押す' },
    });
    const action = await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'action'));
    expect(action.type === 'action' && action.question).toContain('保存ボタンを押す');
    expect(driver.calls.some((call) => call.name === 'click')).toBe(false);
    const stored = s.store.events('c1', 0).find((event) => event.type === 'action');
    if (stored?.type !== 'action') throw new Error('no action');
    await s.app.request(`/conversations/c1/answers/${stored.actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: 'allow' }),
    });
    expect((await call).isError).toBeFalsy();
    expect(driver.calls).toContainEqual({
      name: 'click',
      args: { pid: 501, window_id: 7, element_token: 's0000002a:3', session: 'jarvis' },
    });
  });

  it('keeps its card open through talk, and acts only once the owner allows it', async () => {
    const harness = new FakeHarness();
    harness.onSend = () => {};
    const driver = fakeDriver();
    current = setup(harness, {
      control: {
        driver,
        openUrl: async () => ({ ok: true, data: null }),
        quitApp: async () => ({ ok: true, data: null }),
        ownPids: [],
        policy: {
          look: 'allow',
          open: 'allow',
          visit: 'ask',
          arrange: 'allow',
          operate: 'ask',
          quit: 'ask',
          panel: 'allow',
          rewrite: 'allow',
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
      name: 'mac_click',
      arguments: { pid: 501, window_id: 7, element_token: 's0000002a:3', what: '保存ボタンを押す' },
    });
    await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'action'));
    const res = await send('それより今何時？', 'k2');
    expect(await res.json()).toMatchObject({ added: true });
    expect(harness.added).toEqual(['それより今何時？']);
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'action-closed')).toBe(false);
    expect(driver.calls.some((call) => call.name === 'click')).toBe(false);
    expect(await (await send('許可', 'k3')).json()).toMatchObject({ choice: 'allow' });
    expect((await call).isError).toBeFalsy();
    expect(driver.calls).toContainEqual({
      name: 'click',
      args: { pid: 501, window_id: 7, element_token: 's0000002a:3', session: 'jarvis' },
    });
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
            readings: ['ふどき', 'フドキ', 'ふどき'],
          },
        }),
      ),
    ).toBe('Fixed "風土記": its readings are now only the ones given.');
    expect(textOf(await client.callTool({ name: 'vocabulary_list', arguments: {} }))).toBe(
      '風土記 | readings: ふどき, フドキ\nJarvis',
    );
    const notKana = await client.callTool({
      name: 'vocabulary_set',
      arguments: { word: '風土記', readings: ['不動機'] },
    });
    expect(notKana.isError).toBe(true);

    const bad = await client.callTool({ name: 'vocabulary_set', arguments: { word: '二行\nの言葉' } });
    expect(bad.isError).toBe(true);
    const missing = await client.callTool({ name: 'vocabulary_remove', arguments: { word: 'ない' } });
    expect(missing.isError).toBe(true);
    expect(textOf(await client.callTool({ name: 'vocabulary_remove', arguments: { word: 'Jarvis' } }))).toBe(
      'Removed "Jarvis".',
    );

    const response = await s.app.request('/vocabulary', { headers: clientHeaders() });
    expect(await response.json()).toEqual({
      words: [{ word: '風土記', readings: ['ふどき', 'フドキ'] }],
    });
    const refused = await s.app.request('/vocabulary', { headers: { host: HOST } });
    expect(refused.status).toBe(401);
  });

  it('renames a word in the vocabulary, keeping only what is given', async () => {
    const { s, client } = await started();
    s.store.setWord('ジャービス', ['じゃーびす']);
    s.store.setWord('風土記', []);
    const rename = (args: Record<string, unknown>) => client.callTool({ name: 'vocabulary_set', arguments: args });
    expect(textOf(await rename({ word: 'Jarvis', was: 'ジャービス', readings: ['ジャービス'] }))).toBe(
      'Renamed "ジャービス" to "Jarvis".',
    );
    expect((await rename({ word: 'X', was: 'ない' })).isError).toBe(true);
    expect((await rename({ word: '風土記', was: 'Jarvis' })).isError).toBe(true);
    expect(s.store.words()).toEqual([
      { word: '風土記', readings: [] },
      { word: 'Jarvis', readings: ['ジャービス'] },
    ]);
  });

  it('keeps the vocabulary to its limit', async () => {
    const { s, client } = await started();
    for (let i = 0; i < MAX_WORDS; i++) s.store.setWord(`w${i}`, []);
    const full = await client.callTool({ name: 'vocabulary_set', arguments: { word: '新しい' } });
    expect(full.isError).toBe(true);
    const changed = await client.callTool({
      name: 'vocabulary_set',
      arguments: { word: 'w0', readings: ['だぶりゅー'] },
    });
    expect(changed.isError).toBeFalsy();
  });
});
