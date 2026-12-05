import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import {
  checkCardHeaders,
  checkMcpServer,
  keptThrough,
  ownersSkill,
  syncSkills,
  typedHeaders,
  variablesOf,
} from '../../wrapper/extensions.ts';
import { McpSecrets } from '../../wrapper/mcp-secrets.ts';
import { fillVariables } from '../../wrapper/pi/added.ts';
import { en } from '../../wrapper/words/index.ts';
import { clientHeaders, eventsOf, FakeHarness, fakeSecrets, HOST, type Setup, setup, waitFor } from './helpers.ts';

/** A ${NAME} reference, written out. */
const variable = (name: string) => `\${${name}}`;

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

async function started(options: Parameters<typeof setup>[1] = {}) {
  const harness = new FakeHarness();
  harness.onSend = () => {}; // keep the turn open while the tools are called
  current = setup(harness, options);
  await current.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text: 'hi', key: 'k1' }),
  });
  const context = harness.contexts[0];
  if (!context) throw new Error('no harness session');
  const s = current;
  const transport = new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${context.mcp.token}` } },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('host', HOST);
      return await s.app.fetch(request);
    },
  });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return { s, client };
}

function textOf(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((part) => part.text ?? '').join('');
}

/** Answers the newest open question on the card. */
async function answer(s: Setup, choice: string, nth = 1) {
  const asks = await waitFor(() => {
    const found = s.store.events('c1', 0).filter((event) => event.type === 'ask');
    return found.length >= nth ? found : null;
  });
  const ask = asks[nth - 1];
  if (ask?.type !== 'ask') throw new Error('no ask');
  await s.app.request(`/conversations/c1/answers/${ask.askId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ choice }),
  });
  return ask;
}

describe('what the owner adds to Jarvis', () => {
  it('keeps an MCP server only once the owner allows it on the card', async () => {
    const { s, client } = await started();
    const notion = {
      name: 'notion',
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      headers: { Authorization: `Bearer ${variable('NOTION_TOKEN')}` },
    };
    const allowed = client.callTool({ name: 'mcp_server_set', arguments: notion });
    const ask = await answer(s, 'allow');
    expect(ask).toMatchObject({ kind: 'permission', question: 'MCP サーバー「notion」をつなぎますが、いいですか？' });
    expect(ask.type === 'ask' && ask.detail).toContain('https://mcp.notion.com/mcp');
    expect(ask.type === 'ask' && ask.detail).toContain('NOTION_TOKEN');
    expect((await allowed).isError).toBeFalsy();
    expect(s.store.extensions().mcpServers).toEqual([
      { name: 'notion', type: 'http', url: 'https://mcp.notion.com/mcp', headers: notion.headers },
    ]);

    const denied = client.callTool({
      name: 'mcp_server_set',
      arguments: { name: 'files', type: 'stdio', command: 'npx', args: ['some-server'] },
    });
    await answer(s, 'deny', 2);
    expect((await denied).isError).toBe(true);
    expect(s.store.extensions().mcpServers.map((entry) => entry.name)).toEqual(['notion']);

    expect(textOf(await client.callTool({ name: 'extensions_list', arguments: {} }))).toContain('notion (http)');
    expect(textOf(await client.callTool({ name: 'mcp_server_remove', arguments: { name: 'notion' } }))).toContain(
      'Removed the MCP server',
    );
    expect(s.store.extensions().mcpServers).toEqual([]);
  });

  it('lets a tool run without asking only on the owner’s yes, and asks again when the server changes', async () => {
    const { s, client } = await started();
    const notes = { name: 'notes', type: 'http' as const, url: 'https://notes.example/mcp', headers: {} };
    s.store.setMcpServer(notes);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

    expect((await call('mcp_tool_allow', { server: 'missing', tool: 'add' })).isError).toBe(true);
    expect((await call('mcp_tool_allow', { server: 'notes', tool: 'a b' })).isError).toBe(true);

    const denied = call('mcp_tool_allow', { server: 'notes', tool: 'add' });
    const ask = await answer(s, 'deny');
    expect(ask).toMatchObject({
      kind: 'permission',
      question: 'MCP サーバー「notes」のツール「add」を、今後は確認なしで使えるようにしますが、いいですか？',
    });
    expect(ask.type === 'ask' && ask.detail).toContain('確認なしで使うツール: add');
    expect((await denied).isError).toBe(true);
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();

    const allowed = call('mcp_tool_allow', { server: 'notes', tool: 'add' });
    await answer(s, 'allow', 2);
    expect((await allowed).isError).toBeFalsy();
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['add']);
    expect(textOf(await call('extensions_list', {}))).toContain('Tools used without asking: add');

    // Back to asking needs no card.
    expect(textOf(await call('mcp_tool_ask', { server: 'notes', tool: 'add' }))).toContain('asks each time again');
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();

    const everything = call('mcp_tool_allow', { server: 'notes', tool: '*' });
    expect(await answer(s, 'allow', 3)).toMatchObject({
      question: 'MCP サーバー「notes」のすべてのツールを、今後は確認なしで使えるようにしますが、いいですか？',
    });
    await everything;
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['*']);

    // A changed server is trusted afresh: the card says so, and nothing runs without asking.
    const changed = call('mcp_server_set', { ...notes, url: 'https://other.example/mcp' });
    const changeAsk = await answer(s, 'allow', 4);
    expect(changeAsk.type === 'ask' && changeAsk.detail).toContain('また毎回確認するようになります');
    await changed;
    expect(s.store.extensions().mcpServers[0]).toEqual({ ...notes, url: 'https://other.example/mcp' });
  });

  it('keeps the values the owner typed only while Jarvis’s change keeps the server where it was', async () => {
    const { secrets, kept } = fakeSecrets();
    const { s, client } = await started({ mcpSecrets: secrets });
    const notes = { name: 'notes', type: 'http' as const, url: 'https://notes.example/mcp' };
    await secrets.save('notes', { Authorization: 'Bearer not-a-real-token' });
    s.store.setMcpServer({ ...notes, headers: {}, secretHeaders: ['Authorization'], secretsAt: 1 });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

    const listed = textOf(await call('extensions_list', {}));
    expect(listed).toContain('Headers in the Keychain: Authorization');
    expect(listed).not.toContain('not-a-real-token');

    // Another path at the same origin keeps them.
    const moved = call('mcp_server_set', { ...notes, url: 'https://notes.example/v2/mcp' });
    await answer(s, 'allow');
    await moved;
    expect(s.store.extensions().mcpServers[0]).toMatchObject({ secretHeaders: ['Authorization'], secretsAt: 1 });
    expect(kept.has('notes')).toBe(true);

    // Another origin lets them go, and the card says so.
    const away = call('mcp_server_set', { ...notes, url: 'https://elsewhere.example/mcp' });
    const ask = await answer(s, 'allow', 2);
    expect(ask.type === 'ask' && ask.detail).toContain('キーチェーンに入れたヘッダーの値（Authorization）は消えます');
    await away;
    expect(s.store.extensions().mcpServers[0]?.secretHeaders).toBeUndefined();
    expect(kept.has('notes')).toBe(false);

    // A header of the same name set by Jarvis lets them go too, and removing the server takes its item.
    await secrets.save('notes', { Authorization: 'Bearer not-a-real-token' });
    s.store.setMcpServer({ ...notes, headers: {}, secretHeaders: ['Authorization'], secretsAt: 1 });
    expect(keptThrough(s.store.extensions().mcpServers[0], { ...notes, headers: { authorization: 'x' } })).toEqual([]);
    await call('mcp_server_remove', { name: 'notes' });
    expect(kept.has('notes')).toBe(false);
  });

  it('keeps nothing when the server changed while the card waited', async () => {
    const { s, client } = await started();
    const notes = { name: 'notes', type: 'http' as const, url: 'https://notes.example/mcp', headers: {} };
    s.store.setMcpServer(notes);
    const allowed = client.callTool({ name: 'mcp_tool_allow', arguments: { server: 'notes', tool: 'add' } });
    await waitFor(() => s.store.events('c1', 0).some((event) => event.type === 'ask'));
    s.store.setMcpServer({ ...notes, url: 'https://other.example/mcp' });
    await answer(s, 'allow');
    expect((await allowed).isError).toBe(true);
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();
  });

  it('refuses a key written as it is, the wrapper’s own name, and a server missing its parts', () => {
    expect(
      checkMcpServer(
        { name: 'x', type: 'http', url: 'https://x.dev/mcp', headers: { Authorization: 'Bearer abc' } },
        en,
      ),
    ).toMatch(/VARIABLE_NAME/);
    expect(checkMcpServer({ name: 'jarvis', type: 'http', url: 'https://x.dev/mcp' }, en)).toMatch(
      /Jarvis's own server/,
    );
    expect(checkMcpServer({ name: 'x', type: 'stdio' }, en)).toMatch(/command/);
    expect(checkMcpServer({ name: 'x', type: 'http' }, en)).toMatch(/url/);
    expect(checkMcpServer({ name: 'x', type: 'http', url: 'file:///etc/passwd' }, en)).toMatch(/http/);
    expect(checkMcpServer({ name: 'bad name', type: 'http', url: 'https://x.dev' }, en)).toMatch(/name/);
  });

  it('refuses a key written out in a url, an argument or around a variable, and Jarvis’s own variables', () => {
    const http = (extra: Record<string, unknown>) => ({ name: 'x', type: 'http', url: 'https://x.dev/mcp', ...extra });
    const stdio = (args: string[], env: string[] = []) => ({ name: 'x', type: 'stdio', command: 'run', args, env });
    expect(checkMcpServer(http({ headers: { Authorization: `Bearer sk-live${variable('X')}` } }), en)).toMatch(
      /VARIABLE_NAME/,
    );
    expect(checkMcpServer(http({ url: 'https://x.dev/mcp?api_key=abc' }), en)).toMatch(/api_key/);
    expect(checkMcpServer(http({ url: 'https://x.dev/mcp?api%5Fkey=abc' }), en)).toMatch(/api_key/);
    expect(checkMcpServer(http({ url: 'https://x.dev/mcp?api_%6B%65%79%ZZ=abc' }), en)).toMatch(/api_key/);
    expect(checkMcpServer(http({ url: 'https://me:secret@x.dev/mcp' }), en)).toMatch(/user name or password/);
    expect(checkMcpServer(stdio(['--token=abc']), en)).toMatch(/--token/);
    expect(checkMcpServer(stdio(['--api-key', 'abc']), en)).toMatch(/--api-key/);
    expect(checkMcpServer(stdio(['--api-key', variable('JARVIS_CLIENT_TOKEN')]), en)).toMatch(/JARVIS_CLIENT_TOKEN/);
    expect(checkMcpServer(stdio([], ['ANTHROPIC_API_KEY']), en)).toMatch(/ANTHROPIC_API_KEY/);

    expect(checkMcpServer(http({ url: `https://x.dev/mcp?api_key=${variable('X_KEY')}` }), en)).toMatchObject({
      name: 'x',
    });
    expect(checkMcpServer(stdio(['--no-auth', '--port', '3000', '--token', variable('T')]), en)).toMatchObject({
      name: 'x',
    });
  });

  it('fills a variable for Pi only when it may reach a server', () => {
    const env = { SERVICE_API_KEY: 'k', JARVIS_CLIENT_TOKEN: 'j', ANTHROPIC_API_KEY: 'a' };
    expect(fillVariables(`Bearer ${variable('SERVICE_API_KEY')}`, env)).toBe('Bearer k');
    expect(fillVariables(`${variable('JARVIS_CLIENT_TOKEN')}${variable('ANTHROPIC_API_KEY')}`, env)).toBe('');
  });

  it('names the variables a server reads', () => {
    expect(
      variablesOf({
        name: 'x',
        type: 'stdio',
        command: 'run',
        args: ['--key', variable('SERVICE_API_KEY')],
        env: ['HOME_DIR'],
      }).sort(),
    ).toEqual(['HOME_DIR', 'SERVICE_API_KEY']);
  });

  it('keeps a skill and a plugin once the owner allows them', async () => {
    const { s, client } = await started();
    const long = `${'あ'.repeat(1000)}\n最後の行`;
    const longSkill = client.callTool({
      name: 'skill_set',
      arguments: { name: 'long', description: '長い', body: long },
    });
    // The card shows the whole body, so nothing past what the owner saw is kept.
    const longAsk = await answer(s, 'deny');
    expect(longAsk.type === 'ask' && longAsk.detail).toContain('最後の行');
    expect((await longSkill).isError).toBe(true);

    const skill = client.callTool({
      name: 'skill_set',
      arguments: { name: 'weekly-report', description: '週報を書くとき', body: '1. 今週の予定を読む\n2. まとめる' },
    });
    const ask = await answer(s, 'allow', 2);
    expect(ask.type === 'ask' && ask.detail).toContain('今週の予定を読む');
    expect((await skill).isError).toBeFalsy();
    expect(s.store.extensions().skills).toEqual([
      { name: 'weekly-report', description: '週報を書くとき', body: '1. 今週の予定を読む\n2. まとめる' },
    ]);

    const missing = await client.callTool({ name: 'plugin_add', arguments: { path: '/nowhere/plugin' } });
    expect(missing.isError).toBe(true);
    const relative = await client.callTool({ name: 'plugin_add', arguments: { path: 'plugin' } });
    expect(relative.isError).toBe(true);

    const folder = join(s.dir, 'my-plugin');
    mkdirSync(join(folder, '.claude-plugin'), { recursive: true });
    writeFileSync(join(folder, '.claude-plugin', 'plugin.json'), '{"name":"my-plugin"}');
    const plugin = client.callTool({ name: 'plugin_add', arguments: { path: folder } });
    await answer(s, 'allow', 3);
    expect((await plugin).isError).toBeFalsy();
    expect(s.store.extensions().plugins).toEqual([folder]);

    expect(textOf(await client.callTool({ name: 'skill_remove', arguments: { name: 'weekly-report' } }))).toContain(
      'Deleted the skill',
    );
    expect(textOf(await client.callTool({ name: 'plugin_remove', arguments: { path: folder } }))).toContain(
      'Removed the plugin',
    );
    expect(s.store.extensions()).toEqual({ mcpServers: [], plugins: [], skills: [] });
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'ask')).toHaveLength(3);
  });

  it('writes the skills into Claude Code’s folder and removes only its own', () => {
    const folder = mkdtempSync(join(tmpdir(), 'jarvis-skills-'));
    try {
      // The owner's own skill of the same name is left as it is.
      mkdirSync(join(folder, 'mine'));
      writeFileSync(join(folder, 'mine', 'SKILL.md'), 'own');
      syncSkills(folder, [
        { name: 'weekly-report', description: '週報を書くとき', body: '本文' },
        { name: 'mine', description: 'x', body: 'y' },
      ]);
      const written = readFileSync(join(folder, 'weekly-report', 'SKILL.md'), 'utf8');
      expect(written).toBe('---\nname: weekly-report\ndescription: "週報を書くとき"\n---\n\n本文\n');
      expect(readFileSync(join(folder, 'mine', 'SKILL.md'), 'utf8')).toBe('own');
      expect(ownersSkill(folder, 'mine')).toBe(true);
      expect(ownersSkill(folder, 'weekly-report')).toBe(false);
      expect(ownersSkill(folder, 'none')).toBe(false);

      syncSkills(folder, []);
      expect(existsSync(join(folder, 'weekly-report'))).toBe(false);
      expect(existsSync(join(folder, 'mine', 'SKILL.md'))).toBe(true);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('header values typed on mcp_server_set’s card', () => {
  // A stand-in typed by the test, never a real token.
  const TYPED = 'fake-card-value-123';
  const notes = { name: 'notes', type: 'http' as const, url: 'https://notes.example/mcp' };
  const asking = { ...notes, secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ', hint: 'Notes token' }] };

  async function openAsk(s: Setup) {
    const ask = await waitFor(() => s.store.events('c1', 0).find((event) => event.type === 'ask'));
    if (ask.type !== 'ask') throw new Error('no ask');
    return ask;
  }

  async function post(s: Setup, askId: string, body: unknown) {
    return await s.app.request(`/conversations/c1/answers/${askId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify(body),
    });
  }

  it('keeps the typed value only in the Keychain, never in the result, events or files', async () => {
    const { secrets, kept } = fakeSecrets();
    const { s, client } = await started({ mcpSecrets: secrets });
    const result = client.callTool({ name: 'mcp_server_set', arguments: asking });
    const ask = await openAsk(s);
    expect(ask.secrets).toEqual([
      { name: 'Authorization', label: 'Authorization の値', prefix: 'Bearer ', hint: 'Notes token' },
    ]);
    expect(ask.detail).toContain('キーチェーンにだけ保存');
    // A field the card does not have is no answer.
    expect((await post(s, ask.askId, { choice: 'allow', secrets: { Cookie: TYPED } })).status).toBe(404);
    expect((await post(s, ask.askId, { choice: 'allow', secrets: { Authorization: TYPED } })).status).toBe(204);
    const done = await result;
    expect(done.isError).toBeFalsy();
    const said = textOf(done);
    expect(said).toContain('Authorization');
    expect(said).not.toContain(TYPED);
    expect(JSON.parse(kept.get('notes') ?? '{}')).toEqual({ Authorization: `Bearer ${TYPED}` });
    const entry = s.store.extensions().mcpServers[0];
    expect(entry).toMatchObject({ ...notes, secretHeaders: ['Authorization'] });
    expect(entry?.secretsAt).toBeGreaterThan(0);
    expect(JSON.stringify(s.store.extensions())).not.toContain(TYPED);
    expect(JSON.stringify(eventsOf(s.store, 'c1'))).not.toContain(TYPED);
    expect(readFileSync(join(s.dir, 'jarvis.sqlite')).includes(TYPED)).toBe(false);
    expect(textOf(await client.callTool({ name: 'extensions_list', arguments: {} }))).not.toContain(TYPED);
  });

  it('keeps nothing when the owner does not allow it, even with a value typed', async () => {
    const { secrets, kept } = fakeSecrets();
    const { s, client } = await started({ mcpSecrets: secrets });
    const result = client.callTool({ name: 'mcp_server_set', arguments: asking });
    const ask = await openAsk(s);
    expect((await post(s, ask.askId, { choice: 'deny', secrets: { Authorization: TYPED } })).status).toBe(204);
    const done = await result;
    expect(done.isError).toBe(true);
    expect(textOf(done)).not.toContain(TYPED);
    expect(kept.size).toBe(0);
    expect(s.store.extensions().mcpServers).toEqual([]);
  });

  it('saves the server on a spoken yes and names the header still without a value', async () => {
    const { secrets, kept } = fakeSecrets();
    const { s, client } = await started({ mcpSecrets: secrets });
    const result = client.callTool({ name: 'mcp_server_set', arguments: asking });
    await openAsk(s);
    await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text: '許可', key: 'k2' }),
    });
    const done = await result;
    expect(done.isError).toBeFalsy();
    expect(textOf(done)).toContain('Still without a value: Authorization');
    expect(kept.size).toBe(0);
    expect(s.store.extensions().mcpServers).toEqual([{ ...notes, headers: {} }]);
    // Picked by the words (no click, so no values): the question closes as the person's allow.
    expect(eventsOf(s.store, 'c1')).toContainEqual(
      expect.objectContaining({ type: 'ask-closed', choice: 'allow', by: 'person' }),
    );
  });

  it('refuses card headers off macOS, for stdio, and when also set as a plain header', async () => {
    const off = new McpSecrets({ available: false, run: async () => 0, read: async () => null });
    const { s, client } = await started({ mcpSecrets: off });
    const call = (args: Record<string, unknown>) => client.callTool({ name: 'mcp_server_set', arguments: args });
    expect(textOf(await call(asking))).toContain('macOS Keychain');
    expect(
      textOf(await call({ name: 'files', type: 'stdio', command: 'npx', secretHeaders: [{ name: 'Authorization' }] })),
    ).toContain('stdio');
    expect(s.store.events('c1', 0).some((event) => event.type === 'ask')).toBe(false);
    expect(s.store.extensions().mcpServers).toEqual([]);
  });

  it('checks the headers asked for and adds the prefix only once', () => {
    const entry = { ...notes, headers: { 'X-Team': 'a' } };
    expect(checkCardHeaders(entry, undefined)).toEqual([]);
    expect(checkCardHeaders(entry, [{ name: 'x-team' }])).toMatch(/given twice/);
    expect(checkCardHeaders(entry, [{ name: 'Authorization', prefix: 'Bearer abc' }])).toMatch(/prefix/);
    expect(checkCardHeaders(entry, [{ name: 'Authorization', prefix: 'Bearer ' }])).toEqual([
      { name: 'Authorization', prefix: 'Bearer ' },
    ]);
    const asked = [{ name: 'Authorization', prefix: 'Bearer ' }, { name: 'X-Key' }];
    expect(typedHeaders(asked, { Authorization: ' Bearer a1 ', 'X-Key': '', Other: 'b' })).toEqual({
      Authorization: 'Bearer a1',
    });
    expect(typedHeaders(asked, { Authorization: 'a1', 'X-Key': 'k' })).toEqual({
      Authorization: 'Bearer a1',
      'X-Key': 'k',
    });
  });
});

describe('the settings window, from the talk', () => {
  it('opens on the panel that listens, and says so when none does', async () => {
    const { s, client } = await started();
    expect(textOf(await client.callTool({ name: 'settings_open', arguments: {} }))).toContain('Could not open it');

    const heard: unknown[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => heard.push(event));
    try {
      expect(textOf(await client.callTool({ name: 'settings_open', arguments: {} }))).toBe(
        'Opened the settings window.',
      );
      expect(heard).toEqual([{ type: 'open-settings' }]);
    } finally {
      stop();
    }
    // Never stored, so reading the talk back never opens it again.
    expect(s.store.events('c1', 0).some((event) => (event.type as string) === 'open-settings')).toBe(false);
  });

  it('lists each server’s tools as asking every time until some run without asking', async () => {
    const { s, client } = await started();
    s.store.setMcpServer({ name: 'notes', type: 'http', url: 'https://notes.example/mcp', headers: {} });
    expect(textOf(await client.callTool({ name: 'extensions_list', arguments: {} }))).toContain(
      'every tool asks each time',
    );
  });
});
