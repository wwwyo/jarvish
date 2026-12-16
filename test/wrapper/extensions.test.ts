import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import { Conversations } from '../../wrapper/conversations.ts';
import {
  checkMcpServer,
  finishExtensionForm,
  keptThrough,
  ownersSkill,
  placeholdersOf,
  syncSkills,
} from '../../wrapper/extensions.ts';
import { type FinishForm, STANDING, STANDING_FORMS } from '../../wrapper/forms.ts';
import { fillPlaceholders } from '../../wrapper/mcp-client.ts';
import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { en } from '../../wrapper/words/index.ts';
import {
  clientHeaders,
  eventsOf,
  FakeHarness,
  fakeLegacyHeaderSecrets,
  fakeSecrets,
  HOST,
  type Setup,
  setup,
  waitFor,
} from './helpers.ts';

const placeholder = (name: string) => `\${${name}}`;

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

async function started(options: Parameters<typeof setup>[1] = {}) {
  const harness = new FakeHarness();
  harness.onSend = () => {};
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

async function answer(s: Setup, choice: string, nth = 1, values?: Record<string, string>) {
  const actions = await waitFor(() => {
    const found = s.store.events('c1', 0).filter((event) => event.type === 'action');
    return found.length >= nth ? found : null;
  });
  const action = actions[nth - 1];
  if (action?.type !== 'action') throw new Error('no action');
  const response = await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify(values ? { choice, values } : { choice }),
  });
  return Object.assign(action, { taken: response.status === 204 });
}

describe('what the owner adds to Jarvis', () => {
  it('keeps an MCP server only once the owner allows it on the card', async () => {
    const { s, client } = await started();
    const notion = {
      name: 'notion',
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      headers: { Authorization: `Bearer ${placeholder('NOTION_TOKEN')}` },
    };
    const allowed = client.callTool({ name: 'mcp_server_set', arguments: notion });
    const action = await answer(s, 'allow');
    expect(action).toMatchObject({
      kind: 'permission',
      question: 'MCP サーバー「notion」をつなぎますが、いいですか？',
    });
    expect(action.type === 'action' && action.detail).toContain('https://mcp.notion.com/mcp');
    expect(action.type === 'action' && action.detail).toContain('NOTION_TOKEN');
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

  it('asks on the card for the secrets a server names that hold no value yet, and keeps them only in the Keychain', async () => {
    const keychain = fakeSecrets();
    const { s, client } = await started({ secrets: keychain.secrets });
    const secret = 'ntn_typed_on_the_card';
    const notion = {
      name: 'notion',
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      headers: { Authorization: `Bearer ${placeholder('NOTION_TOKEN')}` },
    };
    const allowed = client.callTool({ name: 'mcp_server_set', arguments: notion });
    const empty = await answer(s, 'allow');
    expect(empty).toMatchObject({
      kind: 'permission',
      fields: [{ id: 'NOTION_TOKEN', label: 'NOTION_TOKEN', type: 'secret', required: true }],
      taken: false,
    });
    expect((await answer(s, 'allow', 1, { NOTION_TOKEN: secret })).taken).toBe(true);
    const result = await allowed;
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('NOTION_TOKEN');
    expect(keychain.kept.get('NOTION_TOKEN')).toBe(secret);
    expect(s.store.extensions().secrets?.map((each) => each.name)).toEqual(['NOTION_TOKEN']);
    expect(s.store.extensions().mcpServers.map((entry) => entry.name)).toEqual(['notion']);
    expect(JSON.stringify(eventsOf(s.store, 'c1'))).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(secret);

    const again = client.callTool({
      name: 'mcp_server_set',
      arguments: { ...notion, url: 'https://mcp.notion.com/v2' },
    });
    expect((await answer(s, 'allow', 2)).fields).toBeUndefined();
    expect((await again).isError).toBeFalsy();
  });

  it('keeps a secret typed on the card, and lets it go unless a server reads it', async () => {
    const keychain = fakeSecrets();
    const { s, client } = await started({ secrets: keychain.secrets });
    const set = client.callTool({ name: 'secret_set', arguments: { name: 'GITHUB_TOKEN' } });
    expect((await answer(s, 'allow', 1, { GITHUB_TOKEN: 'ghp_x' })).fields).toEqual([
      { id: 'GITHUB_TOKEN', label: 'GITHUB_TOKEN', type: 'secret', required: true },
    ]);
    expect(textOf(await set)).toContain('${GITHUB_TOKEN}');
    expect(keychain.kept.get('GITHUB_TOKEN')).toBe('ghp_x');

    const denied = client.callTool({ name: 'secret_set', arguments: { name: 'OTHER' } });
    await answer(s, 'deny', 2);
    expect((await denied).isError).toBe(true);
    expect(keychain.kept.has('OTHER')).toBe(false);

    expect(textOf(await client.callTool({ name: 'secret_remove', arguments: { name: 'GITHUB_TOKEN' } }))).toContain(
      'GITHUB_TOKEN',
    );
    expect(keychain.kept.has('GITHUB_TOKEN')).toBe(false);
    expect(s.store.extensions().secrets ?? []).toEqual([]);
    expect((await client.callTool({ name: 'secret_remove', arguments: { name: 'GITHUB_TOKEN' } })).isError).toBe(true);
  });

  it('leaves a secret card open past the wait and keeps the value when the owner types it later', async () => {
    const keychain = fakeSecrets();
    const { legacy } = fakeLegacyHeaderSecrets();
    let store: Setup['store'] | null = null;
    const finishForm: FinishForm = (after, typed, w) => {
      if (after.kind === 'api-key' || !store) throw new Error('unexpected');
      return finishExtensionForm({ store, secrets: keychain.secrets, legacy }, after, typed, w);
    };
    const { s, client } = await started({ secrets: keychain.secrets, actionTimeoutMs: 20, finishForm });
    store = s.store;
    const set = await client.callTool({ name: 'secret_set', arguments: { name: 'GITHUB_TOKEN' } });
    expect(set.isError).toBeFalsy();
    expect(textOf(set)).toBe(STANDING);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toEqual([
      expect.objectContaining({ stays: true, fields: [expect.objectContaining({ id: 'GITHUB_TOKEN' })] }),
    ]);
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'action-closed')).toBe(false);
    expect(eventsOf(s.store, 'c1').find((event) => event.type === 'action')).not.toHaveProperty('detail');

    expect(textOf(await client.callTool({ name: 'secret_set', arguments: { name: 'GITHUB_TOKEN' } }))).toBe(STANDING);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toHaveLength(1);

    await s.conversations.clear('c1');
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'cleared')).toBe(true);
    expect((await answer(s, 'allow', 1, { GITHUB_TOKEN: 'ghp_x' })).taken).toBe(true);
    await waitFor(() => keychain.kept.get('GITHUB_TOKEN'));
    expect(s.store.extensions().secrets?.map((each) => each.name)).toEqual(['GITHUB_TOKEN']);
    expect(s.store.setting(STANDING_FORMS)).toBeNull();
  });

  it('keeps a card that stays across a restart and adds the server once the owner answers it', async () => {
    const keychain = fakeSecrets();
    const { legacy } = fakeLegacyHeaderSecrets();
    const { s, client } = await started({ secrets: keychain.secrets, actionTimeoutMs: 20 });
    const notion = {
      name: 'notion',
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      headers: { Authorization: `Bearer ${placeholder('NOTION_TOKEN')}` },
    };
    expect(textOf(await client.callTool({ name: 'mcp_server_set', arguments: notion }))).toBe(STANDING);
    expect(s.store.extensions().mcpServers).toEqual([]);
    const card = eventsOf(s.store, 'c1').find((event) => event.type === 'action') as { actionId: string };

    const finished: string[] = [];
    const again = new Conversations({
      store: s.store,
      harness: new FakeHarness(),
      mcpUrl: `http://${HOST}/mcp`,
      finishForm: async (after, typed, w) => {
        if (after.kind === 'api-key') throw new Error('unexpected');
        finished.push(after.kind);
        return finishExtensionForm({ store: s.store, secrets: keychain.secrets, legacy }, after, typed, w);
      },
    });
    expect(await again.answer('c1', card.actionId, 'allow', { NOTION_TOKEN: 'ntn_x' })).toBe(true);
    await waitFor(() => s.store.extensions().mcpServers.length > 0);
    expect(finished).toEqual(['server']);
    expect(keychain.kept.get('NOTION_TOKEN')).toBe('ntn_x');
    expect(await again.answer('c1', card.actionId, 'allow', { NOTION_TOKEN: 'ntn_x' })).toBe(false);
    await again.close();
  });

  it('takes the sign-in as it is when a change card is answered late, and lets it go if the server moved', async () => {
    const { s } = await started();
    const { legacy } = fakeLegacyHeaderSecrets();
    const keychain = fakeSecrets();
    const forgot: string[] = [];
    const probed: string[] = [];
    const oauth = {
      forget: async (name: string) => {
        forgot.push(name);
        return true;
      },
      probe: async (entry: { url?: string }) => {
        probed.push(entry.url ?? '');
        return null;
      },
    };
    const deps = { store: s.store, secrets: keychain.secrets, legacy, oauth };
    const at = (url: string, signedInAt?: number) => ({
      name: 'linear',
      type: 'http' as const,
      url,
      ...(signedInAt ? { signedInAt } : {}),
    });
    const late = (url: string) =>
      finishExtensionForm(deps, { kind: 'server', entry: at(url, 5), letGo: false }, {}, en);

    s.store.setMcpServer(at('https://a.example/mcp'));
    expect(await late('https://a.example/mcp')).toBeNull();
    expect(s.store.extensions().mcpServers[0]?.signedInAt).toBeUndefined();

    s.store.setMcpServer(at('https://a.example/mcp', 7));
    expect(await late('https://a.example/mcp')).toBeNull();
    expect(s.store.extensions().mcpServers[0]?.signedInAt).toBe(7);
    expect(forgot).toEqual([]);

    expect(await late('https://b.example/mcp')).toBeNull();
    expect(s.store.extensions().mcpServers[0]?.signedInAt).toBeUndefined();
    expect(forgot).toEqual(['linear']);
    expect(probed).toEqual(['https://a.example/mcp', 'https://b.example/mcp']);
  });

  it('saves nothing when a change card answered late moves the server but the Keychain keeps the sign-in', async () => {
    const { s } = await started();
    const { legacy } = fakeLegacyHeaderSecrets();
    const keychain = fakeSecrets();
    const oauth = { forget: async () => false, probe: async () => null };
    const deps = { store: s.store, secrets: keychain.secrets, legacy, oauth };
    const before = { name: 'linear', type: 'http' as const, url: 'https://a.example/mcp', signedInAt: 7 };
    s.store.setMcpServer(before);
    const moved = { ...before, url: 'https://b.example/mcp' };
    expect(await finishExtensionForm(deps, { kind: 'server', entry: moved, letGo: false }, {}, en)).toBe(
      en.oauth.notMoved,
    );
    expect(s.store.extensions().mcpServers).toEqual([before]);
  });

  it('lets a tool run without asking only on the owner’s yes, and asks again when the server changes', async () => {
    const { s, client } = await started();
    const notes = { name: 'notes', type: 'http' as const, url: 'https://notes.example/mcp', headers: {} };
    s.store.setMcpServer(notes);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

    expect((await call('mcp_tool_allow', { server: 'missing', tool: 'add' })).isError).toBe(true);
    expect((await call('mcp_tool_allow', { server: 'notes', tool: 'a b' })).isError).toBe(true);

    const denied = call('mcp_tool_allow', { server: 'notes', tool: 'add' });
    const action = await answer(s, 'deny');
    expect(action).toMatchObject({
      kind: 'permission',
      question: 'MCP サーバー「notes」のツール「add」を、今後は確認なしで使えるようにしますが、いいですか？',
    });
    expect(action.type === 'action' && action.detail).toContain('確認なしで使うツール: add');
    expect((await denied).isError).toBe(true);
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();

    const allowed = call('mcp_tool_allow', { server: 'notes', tool: 'mcp__notes__add' });
    await answer(s, 'allow', 2);
    expect((await allowed).isError).toBeFalsy();
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['add']);
    expect(textOf(await call('extensions_list', {}))).toContain('Tools used without asking: add');

    expect(textOf(await call('mcp_tool_ask', { server: 'notes', tool: 'add' }))).toContain('asks each time again');
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();

    const everything = call('mcp_tool_allow', { server: 'notes', tool: '*' });
    expect(await answer(s, 'allow', 3)).toMatchObject({
      question: 'MCP サーバー「notes」のすべてのツールを、今後は確認なしで使えるようにしますが、いいですか？',
    });
    await everything;
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['*']);

    const changed = call('mcp_server_set', { ...notes, url: 'https://other.example/mcp' });
    const changeAction = await answer(s, 'allow', 4);
    expect(changeAction.type === 'action' && changeAction.detail).toContain('また毎回確認するようになります');
    await changed;
    expect(s.store.extensions().mcpServers[0]).toEqual({ ...notes, url: 'https://other.example/mcp' });
  });

  it("lets a plugin's MCP tool run without asking only on the owner's yes, and ask again", async () => {
    const plugin = mkdtempSync(join(tmpdir(), 'plugin-'));
    mkdirSync(join(plugin, '.claude-plugin'));
    writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'notes' }));
    writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { command: 'node' } } }));
    let permissions!: ToolPermissions;
    const { s, client } = await started({
      pluginServers: (_dir, store) => {
        permissions = new ToolPermissions({ extensions: store, settings: store, pluginDirs: () => [plugin] });
        return { permissions, entry: () => null };
      },
    });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const allowed = () => permissions.servers().find((each) => each.name === 'plugin_notes_notes')?.allowed;

    const denied = call('mcp_tool_allow', { server: 'plugin_notes_notes', tool: 'rg' });
    await answer(s, 'deny');
    expect((await denied).isError).toBe(true);
    expect(allowed()).toEqual([]);

    const yes = call('mcp_tool_allow', { server: 'plugin_notes_notes', tool: 'rg' });
    await answer(s, 'allow', 2);
    expect((await yes).isError).toBeFalsy();
    expect(allowed()).toEqual(['rg']);

    expect(textOf(await call('mcp_tool_ask', { server: 'plugin_notes_notes', tool: 'rg' }))).toContain(
      'asks each time again',
    );
    expect(allowed()).toEqual([]);
    expect((await call('mcp_tool_allow', { server: 'plugin_other_x', tool: 'rg' })).isError).toBe(true);

    const every = call('mcp_tool_allow', { server: 'plugin_notes_notes', tool: '*' });
    await answer(s, 'allow', 3);
    expect((await every).isError).toBeFalsy();
    const one = await call('mcp_tool_ask', { server: 'plugin_notes_notes', tool: 'rg' });
    expect(one.isError).toBe(true);
    expect(textOf(one)).toContain('lets all its tools run without asking');
    expect(allowed()).toEqual(['*']);
    expect(textOf(await call('mcp_tool_ask', { server: 'plugin_notes_notes' }))).toContain('ask each time again');
    expect(allowed()).toEqual([]);
    rmSync(plugin, { recursive: true, force: true });
  });

  it('treats an added server named like a plugin’s as an added one, so a change while asking is refused', async () => {
    let permissions!: ToolPermissions;
    const { s, client } = await started({
      pluginServers: (_dir, store) => {
        permissions = new ToolPermissions({ extensions: store, settings: store, pluginDirs: () => [] });
        return { permissions, entry: () => null };
      },
    });
    const named = { name: 'plugin_notes_notes', type: 'http' as const, url: 'https://notes.example/mcp', headers: {} };
    s.store.setMcpServer(named);
    const asking = client.callTool({ name: 'mcp_tool_allow', arguments: { server: named.name, tool: 'rg' } });
    await waitFor(() => s.store.events('c1', 0).find((event) => event.type === 'action') ?? null);
    s.store.setMcpServer({ ...named, url: 'https://other.example/mcp' });
    await answer(s, 'allow');
    expect((await asking).isError).toBe(true);
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();
    expect(permissions.allows('mcp__plugin_notes_notes__rg')).toBe(false);
  });

  it('keeps the values the owner typed only while Jarvis’s change keeps the server where it was', async () => {
    const { legacy, kept } = fakeLegacyHeaderSecrets();
    const { s, client } = await started({ legacyHeaderSecrets: legacy });
    const notes = { name: 'notes', type: 'http' as const, url: 'https://notes.example/mcp' };
    await legacy.save('notes', { Authorization: 'Bearer not-a-real-token' });
    s.store.setMcpServer({ ...notes, headers: {}, secretHeaders: ['Authorization'], secretsAt: 1 });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

    const listed = textOf(await call('extensions_list', {}));
    expect(listed).toContain('Headers in the Keychain: Authorization');
    expect(listed).not.toContain('not-a-real-token');

    const moved = call('mcp_server_set', { ...notes, url: 'https://notes.example/v2/mcp' });
    await answer(s, 'allow');
    await moved;
    expect(s.store.extensions().mcpServers[0]).toMatchObject({ secretHeaders: ['Authorization'], secretsAt: 1 });
    expect(kept.has('notes')).toBe(true);

    const away = call('mcp_server_set', { ...notes, url: 'https://elsewhere.example/mcp' });
    const action = await answer(s, 'allow', 2);
    expect(action.type === 'action' && action.detail).toContain(
      'キーチェーンに入れたヘッダーの値（Authorization）は消えます',
    );
    await away;
    expect(s.store.extensions().mcpServers[0]?.secretHeaders).toBeUndefined();
    expect(kept.has('notes')).toBe(false);

    await legacy.save('notes', { Authorization: 'Bearer not-a-real-token' });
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
    await waitFor(() => s.store.events('c1', 0).some((event) => event.type === 'action'));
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
    ).toMatch(/Keep it in a secret/);
    expect(checkMcpServer({ name: 'jarvis', type: 'http', url: 'https://x.dev/mcp' }, en)).toMatch(
      /Jarvis's own server/,
    );
    expect(checkMcpServer({ name: 'x', type: 'stdio' }, en)).toMatch(/command/);
    expect(checkMcpServer({ name: 'x', type: 'http' }, en)).toMatch(/url/);
    expect(checkMcpServer({ name: 'x', type: 'http', url: 'file:///etc/passwd' }, en)).toMatch(/http/);
    expect(checkMcpServer({ name: 'bad name', type: 'http', url: 'https://x.dev' }, en)).toMatch(/name/);
  });

  it('refuses a key written out in a url, an argument or around a placeholder, and Jarvis’s own variables', () => {
    const http = (extra: Record<string, unknown>) => ({ name: 'x', type: 'http', url: 'https://x.dev/mcp', ...extra });
    const stdio = (args: string[], env: string[] = []) => ({ name: 'x', type: 'stdio', command: 'run', args, env });
    expect(checkMcpServer(http({ headers: { Authorization: `Bearer sk-live${placeholder('X')}` } }), en)).toMatch(
      /Keep it in a secret/,
    );
    expect(checkMcpServer(http({ url: 'https://x.dev/mcp?api_key=abc' }), en)).toMatch(/api_key/);
    expect(checkMcpServer(http({ url: 'https://x.dev/mcp?api%5Fkey=abc' }), en)).toMatch(/api_key/);
    expect(checkMcpServer(http({ url: 'https://x.dev/mcp?api_%6B%65%79%ZZ=abc' }), en)).toMatch(/api_key/);
    expect(checkMcpServer(http({ url: 'https://me:secret@x.dev/mcp' }), en)).toMatch(/user name or password/);
    expect(checkMcpServer(stdio(['--token=abc']), en)).toMatch(/--token/);
    expect(checkMcpServer(stdio(['--api-key', 'abc']), en)).toMatch(/--api-key/);
    expect(checkMcpServer(stdio(['--api-key', placeholder('JARVIS_CLIENT_TOKEN')]), en)).toMatch(/JARVIS_CLIENT_TOKEN/);
    expect(checkMcpServer(stdio([], ['ANTHROPIC_API_KEY']), en)).toMatch(/ANTHROPIC_API_KEY/);

    expect(checkMcpServer(http({ url: `https://x.dev/mcp?api_key=${placeholder('X_KEY')}` }), en)).toMatchObject({
      name: 'x',
    });
    expect(checkMcpServer(stdio(['--no-auth', '--port', '3000', '--token', placeholder('T')]), en)).toMatchObject({
      name: 'x',
    });
  });

  it('fills a placeholder for Pi only when it may reach a server', () => {
    const env = { SERVICE_API_KEY: 'k', JARVIS_CLIENT_TOKEN: 'j', ANTHROPIC_API_KEY: 'a' };
    expect(fillPlaceholders(`Bearer ${placeholder('SERVICE_API_KEY')}`, env)).toBe('Bearer k');
    expect(fillPlaceholders(`${placeholder('JARVIS_CLIENT_TOKEN')}${placeholder('ANTHROPIC_API_KEY')}`, env)).toBe('');
  });

  it('names the placeholders a server reads', () => {
    expect(
      placeholdersOf({
        name: 'x',
        type: 'stdio',
        command: 'run',
        args: ['--key', placeholder('SERVICE_API_KEY')],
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
    const longAction = await answer(s, 'deny');
    expect(longAction.type === 'action' && longAction.detail).toContain('最後の行');
    expect((await longSkill).isError).toBe(true);

    const skill = client.callTool({
      name: 'skill_set',
      arguments: { name: 'weekly-report', description: '週報を書くとき', body: '1. 今週の予定を読む\n2. まとめる' },
    });
    const action = await answer(s, 'allow', 2);
    expect(action.type === 'action' && action.detail).toContain('今週の予定を読む');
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

    const moved = join(s.dir, 'moved-plugin');
    mkdirSync(join(moved, '.claude-plugin'), { recursive: true });
    writeFileSync(join(moved, '.claude-plugin', 'plugin.json'), '{"name":"my-plugin"}');
    const notAdded = await client.callTool({ name: 'plugin_add', arguments: { path: moved, from: '/nowhere' } });
    expect(notAdded.isError).toBe(true);
    const move = client.callTool({ name: 'plugin_add', arguments: { path: moved, from: folder } });
    await answer(s, 'allow', 4);
    expect((await move).isError).toBeFalsy();
    expect(s.store.extensions().plugins).toEqual([moved]);

    expect(textOf(await client.callTool({ name: 'skill_remove', arguments: { name: 'weekly-report' } }))).toContain(
      'Deleted the skill',
    );
    expect(textOf(await client.callTool({ name: 'plugin_remove', arguments: { path: moved } }))).toContain(
      'Removed the plugin',
    );
    expect(s.store.extensions()).toEqual({ mcpServers: [], plugins: [], skills: [] });
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toHaveLength(4);
  });

  it('writes the skills into Claude Code’s folder and removes only its own', () => {
    const folder = mkdtempSync(join(tmpdir(), 'jarvis-skills-'));
    try {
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
