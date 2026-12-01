import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('the jarvis MCP server', () => {
  async function started() {
    const harness = new FakeHarness();
    harness.onSend = () => {}; // keep the turn open while the tools are called
    current = setup(harness);
    await current.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: 'hi', key: 'k1' }),
    });
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    return { s: current, context, client: await connect(current, context.mcp.token) };
  }

  it('lists show_ui with the blocks schema, and show_visual', async () => {
    const { client } = await started();
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual(['show_ui', 'show_visual']);
    const showUi = tools.find((tool) => tool.name === 'show_ui');
    expect(JSON.stringify(showUi?.inputSchema)).toContain('choices');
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
    });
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
        openUrl: async () => ({ ok: true, data: null }),
        policy: { look: 'allow', open: 'allow', arrange: 'allow', operate: 'ask', quit: 'ask' },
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

  it('refuses the client token: only harness sessions may call it', async () => {
    const harness = new FakeHarness();
    current = setup(harness);
    await expect(connect(current, 'client-token-for-tests')).rejects.toThrow();
  });
});
