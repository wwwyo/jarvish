import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { clientHeaders, FakeHarness, fakeSecrets, HOST, type Setup, setup } from './helpers.ts';

let current: Setup | null = null;
const folders: string[] = [];
afterEach(async () => {
  await current?.cleanup();
  current = null;
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function started(options: Parameters<typeof setup>[1] = {}): Setup {
  current = setup(new FakeHarness(), options);
  return current;
}

function call(s: Setup, method: string, path: string, body?: unknown, headers = clientHeaders()) {
  return s.app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

/** A ${NAME} reference, written out. */
const variable = (name: string) => `\${${name}}`;

const notes = { name: 'notes', type: 'http', url: 'https://notes.example/mcp' };

describe('the settings window', () => {
  it('needs the host, the origin and the install token', async () => {
    const s = started();
    expect((await call(s, 'GET', '/extensions', undefined, { host: HOST })).status).toBe(401);
    expect(
      (await call(s, 'GET', '/extensions', undefined, clientHeaders({ authorization: 'Bearer wrong' }))).status,
    ).toBe(401);
    expect((await call(s, 'GET', '/extensions', undefined, clientHeaders({ host: 'evil.example' }))).status).toBe(403);
    expect(
      (await call(s, 'GET', '/extensions', undefined, clientHeaders({ origin: 'https://evil.example' }))).status,
    ).toBe(403);
    const page = await call(
      s,
      'DELETE',
      '/extensions/skills/x',
      undefined,
      clientHeaders({ origin: `http://${HOST}` }),
    );
    expect(page.status).toBe(404);
    expect(page.headers.get('access-control-allow-origin')).toBe(`http://${HOST}`);
  });

  it('shows what was added, without the skills’ bodies', async () => {
    const s = started();
    s.store.setMcpServer({ ...notes, type: 'http', headers: {}, allowed: ['add'] });
    s.store.setSkill({ name: 'weekly-report', description: '週報を書くとき', body: '手順の本文' });
    const response = await call(s, 'GET', '/extensions');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      mcpServers: [{ name: 'notes', type: 'http', url: 'https://notes.example/mcp', headers: {}, allowed: ['add'] }],
      plugins: [],
      pluginServers: [],
      skills: [{ name: 'weekly-report', description: '週報を書くとき' }],
    });
  });

  it('adds and removes a server on the owner’s click, with the same checks as Jarvis’s tool', async () => {
    const s = started();
    const added = await call(s, 'POST', '/extensions/mcp-servers', notes);
    expect(added.status).toBe(200);
    expect(((await added.json()) as { message: string }).message).toContain('保存しました');
    expect(s.store.extensions().mcpServers.map((entry) => entry.name)).toEqual(['notes']);

    const key = await call(s, 'POST', '/extensions/mcp-servers', {
      name: 'leaky',
      type: 'http',
      url: 'https://x.example/mcp',
      headers: { Authorization: 'Bearer sk-live-123' },
    });
    expect(key.status).toBe(400);
    expect(((await key.json()) as { error: string }).error).toContain('そのまま書かず');
    expect((await call(s, 'POST', '/extensions/mcp-servers', { ...notes, name: 'jarvis' })).status).toBe(400);

    expect((await call(s, 'DELETE', '/extensions/mcp-servers/notes')).status).toBe(200);
    expect((await call(s, 'DELETE', '/extensions/mcp-servers/notes')).status).toBe(404);
    expect(s.store.extensions().mcpServers).toEqual([]);
  });

  it('keeps the header values the owner types in the Keychain, never in the settings or an answer', async () => {
    const { secrets, kept } = fakeSecrets();
    const s = started({ mcpSecrets: secrets });
    const token = 'not-a-real-token';
    const added = await call(s, 'POST', '/extensions/mcp-servers', {
      ...notes,
      secrets: { Authorization: `Bearer ${token}` },
    });
    expect(added.status).toBe(200);
    expect(JSON.parse(kept.get('notes') ?? '')).toEqual({ Authorization: `Bearer ${token}` });
    const entry = s.store.extensions().mcpServers[0];
    expect(entry?.secretHeaders).toEqual(['Authorization']);
    expect(typeof entry?.secretsAt).toBe('number');
    expect(JSON.stringify(s.store.extensions())).not.toContain(token);
    const shown = await (await call(s, 'GET', '/extensions')).text();
    expect(shown).toContain('Authorization');
    expect(shown).not.toContain(token);

    // Changed without the header, the server keeps none.
    expect((await call(s, 'PUT', '/extensions/mcp-servers/notes', notes)).status).toBe(200);
    expect(kept.has('notes')).toBe(false);
    expect(s.store.extensions().mcpServers[0]?.secretHeaders).toBeUndefined();

    await call(s, 'PUT', '/extensions/mcp-servers/notes', { ...notes, secrets: { 'X-Key': 'k' } });
    expect(kept.has('notes')).toBe(true);
    expect((await call(s, 'DELETE', '/extensions/mcp-servers/notes')).status).toBe(200);
    expect(kept.has('notes')).toBe(false);
  });

  it('keeps no values it cannot put in the Keychain, and none for a header set twice or a command', async () => {
    const off = started();
    const noKeychain = await call(off, 'POST', '/extensions/mcp-servers', { ...notes, secrets: { 'X-Key': 'k' } });
    expect(noKeychain.status).toBe(501);
    expect(off.store.extensions().mcpServers).toEqual([]);
    await off.cleanup();

    const failing = fakeSecrets({ failSave: true });
    const s = started({ mcpSecrets: failing.secrets });
    expect((await call(s, 'POST', '/extensions/mcp-servers', { ...notes, secrets: { 'X-Key': 'k' } })).status).toBe(
      500,
    );
    expect(s.store.extensions().mcpServers).toEqual([]);
    await s.cleanup();

    const { secrets, kept } = fakeSecrets();
    const t = started({ mcpSecrets: secrets });
    const twice = await call(t, 'POST', '/extensions/mcp-servers', {
      ...notes,
      headers: { 'X-Key': variable('KEY') },
      secrets: { 'x-key': 'k' },
    });
    expect(twice.status).toBe(400);
    expect(((await twice.json()) as { error: string }).error).toContain('2 つ');
    const stdio = await call(t, 'POST', '/extensions/mcp-servers', {
      name: 'files',
      type: 'stdio',
      command: 'npx',
      secrets: { 'X-Key': 'k' },
    });
    expect(stdio.status).toBe(400);
    expect(kept.size).toBe(0);
  });

  it('lets a tool run without asking, and asks again, per tool', async () => {
    const s = started();
    await call(s, 'POST', '/extensions/mcp-servers', notes);
    expect((await call(s, 'POST', '/extensions/mcp-servers/notes/allowed', { tool: 'add' })).status).toBe(200);
    expect((await call(s, 'POST', '/extensions/mcp-servers/notes/allowed', { tool: 'search' })).status).toBe(200);
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['add', 'search']);
    expect((await call(s, 'POST', '/extensions/mcp-servers/notes/allowed', { tool: 'a b' })).status).toBe(400);
    expect((await call(s, 'POST', '/extensions/mcp-servers/missing/allowed', { tool: 'add' })).status).toBe(404);

    expect((await call(s, 'DELETE', '/extensions/mcp-servers/notes/allowed/add')).status).toBe(200);
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['search']);

    await call(s, 'POST', '/extensions/mcp-servers/notes/allowed', { tool: '*' });
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['*']);
    expect((await call(s, 'DELETE', `/extensions/mcp-servers/notes/allowed/${encodeURIComponent('*')}`)).status).toBe(
      200,
    );
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();

    // Moving the server somewhere else trusts it afresh; a change in the same place keeps what was allowed.
    await call(s, 'POST', '/extensions/mcp-servers/notes/allowed', { tool: 'add' });
    await call(s, 'PUT', '/extensions/mcp-servers/notes', { ...notes, url: 'https://notes.example/v2/mcp' });
    expect(s.store.extensions().mcpServers[0]?.allowed).toEqual(['add']);
    await call(s, 'PUT', '/extensions/mcp-servers/notes', { ...notes, url: 'https://other.example/mcp' });
    expect(s.store.extensions().mcpServers[0]?.allowed).toBeUndefined();
  });

  it('adds a server under a new name only, and changes one under its own name', async () => {
    const s = started();
    expect((await call(s, 'POST', '/extensions/mcp-servers', notes)).status).toBe(200);
    expect((await call(s, 'POST', '/extensions/mcp-servers', notes)).status).toBe(409);
    expect((await call(s, 'PUT', '/extensions/mcp-servers/missing', { ...notes, name: 'missing' })).status).toBe(404);
    expect((await call(s, 'PUT', '/extensions/mcp-servers/notes', { ...notes, name: 'other' })).status).toBe(400);
    const changed = await call(s, 'PUT', '/extensions/mcp-servers/notes', {
      name: 'notes',
      type: 'stdio',
      command: 'npx',
      args: ['notes-mcp'],
    });
    expect(changed.status).toBe(200);
    expect(s.store.extensions().mcpServers).toEqual([
      { name: 'notes', type: 'stdio', command: 'npx', args: ['notes-mcp'], env: [] },
    ]);
  });

  it('keeps a Keychain value left empty, replaces one typed, and never shows either', async () => {
    const { secrets, kept } = fakeSecrets();
    const s = started({ mcpSecrets: secrets });
    await call(s, 'POST', '/extensions/mcp-servers', {
      ...notes,
      secrets: { Authorization: 'Bearer first-value', 'X-Team': 'team-value' },
    });
    const at = s.store.extensions().mcpServers[0]?.secretsAt;

    // Nothing typed and every value kept: the Keychain is not touched.
    const same = await call(s, 'PUT', '/extensions/mcp-servers/notes', {
      ...notes,
      url: 'https://notes.example/v2/mcp',
      keep: ['Authorization', 'X-Team'],
    });
    expect(same.status).toBe(200);
    expect(s.store.extensions().mcpServers[0]?.secretsAt).toBe(at);
    expect(s.store.extensions().mcpServers[0]?.url).toBe('https://notes.example/v2/mcp');

    // One kept, one typed again, one dropped.
    const changed = await call(s, 'PUT', '/extensions/mcp-servers/notes', {
      ...notes,
      keep: ['Authorization'],
      secrets: { 'X-Other': 'other-value' },
    });
    expect(changed.status).toBe(200);
    expect(JSON.parse(kept.get('notes') ?? '')).toEqual({
      Authorization: 'Bearer first-value',
      'X-Other': 'other-value',
    });
    expect(s.store.extensions().mcpServers[0]?.secretHeaders).toEqual(['Authorization', 'X-Other']);
    const shown = await (await call(s, 'GET', '/extensions')).text();
    expect(shown).not.toContain('first-value');
    expect(shown).not.toContain('other-value');
    expect(await changed.text()).not.toContain('first-value');

    // A header that is not in the Keychain cannot be kept, nor one typed again beside it.
    expect((await call(s, 'PUT', '/extensions/mcp-servers/notes', { ...notes, keep: ['X-Team'] })).status).toBe(400);
    const twice = await call(s, 'PUT', '/extensions/mcp-servers/notes', {
      ...notes,
      keep: ['Authorization'],
      secrets: { authorization: 'x' },
    });
    expect(twice.status).toBe(400);

    // Moved to another host, the values are typed again rather than sent somewhere new.
    const moved = await call(s, 'PUT', '/extensions/mcp-servers/notes', {
      ...notes,
      url: 'https://elsewhere.example/mcp',
      keep: ['Authorization'],
    });
    expect(moved.status).toBe(400);
    expect(((await moved.json()) as { error: string }).error).toContain('Authorization');
    expect(s.store.extensions().mcpServers[0]?.url).toBe('https://notes.example/mcp');
  });

  it('asks for a value again when the Keychain no longer has it', async () => {
    const { secrets, kept } = fakeSecrets();
    const s = started({ mcpSecrets: secrets });
    await call(s, 'POST', '/extensions/mcp-servers', { ...notes, secrets: { Authorization: 'Bearer v' } });
    kept.delete('notes');
    const answer = await call(s, 'PUT', '/extensions/mcp-servers/notes', {
      ...notes,
      keep: ['Authorization'],
      secrets: { 'X-Team': 't' },
    });
    expect(answer.status).toBe(409);
    expect(s.store.extensions().mcpServers[0]?.secretHeaders).toEqual(['Authorization']);
  });

  it('adds a plugin only where one is, and removes plugins and skills', async () => {
    const s = started();
    const folder = mkdtempSync(join(tmpdir(), 'jarvis-plugin-'));
    folders.push(folder);
    expect((await call(s, 'POST', '/extensions/plugins', { path: folder })).status).toBe(400);
    expect((await call(s, 'POST', '/extensions/plugins', { path: 'relative/path' })).status).toBe(400);
    mkdirSync(join(folder, '.claude-plugin'));
    writeFileSync(join(folder, '.claude-plugin', 'plugin.json'), '{"name":"p"}');
    expect((await call(s, 'POST', '/extensions/plugins', { path: folder })).status).toBe(200);
    expect(s.store.extensions().plugins).toEqual([folder]);
    expect((await call(s, 'DELETE', `/extensions/plugins?path=${encodeURIComponent(folder)}`)).status).toBe(200);
    expect(s.store.extensions().plugins).toEqual([]);

    s.store.setSkill({ name: 'weekly-report', description: '週報', body: '本文' });
    expect((await call(s, 'DELETE', '/extensions/skills/weekly-report')).status).toBe(200);
    expect(s.store.extensions().skills).toEqual([]);
  });

  it('moves a plugin folder to another path', async () => {
    const s = started();
    const plugin = (name: string) => {
      const folder = mkdtempSync(join(tmpdir(), `jarvis-${name}-`));
      folders.push(folder);
      mkdirSync(join(folder, '.claude-plugin'));
      writeFileSync(join(folder, '.claude-plugin', 'plugin.json'), `{"name":"${name}"}`);
      return folder;
    };
    const first = plugin('first');
    const second = plugin('second');
    await call(s, 'POST', '/extensions/plugins', { path: first });
    expect((await call(s, 'PUT', '/extensions/plugins', { from: second, path: first })).status).toBe(409);
    expect((await call(s, 'PUT', '/extensions/plugins', { from: first, path: 'relative' })).status).toBe(400);
    expect((await call(s, 'PUT', '/extensions/plugins', { from: first, path: second })).status).toBe(200);
    expect(s.store.extensions().plugins).toEqual([second]);
    await call(s, 'POST', '/extensions/plugins', { path: first });
    expect((await call(s, 'PUT', '/extensions/plugins', { from: first, path: second })).status).toBe(409);
    expect(s.store.extensions().plugins).toEqual([second, first]);
  });

  it('adds, reads whole and changes a skill', async () => {
    const s = started();
    const skill = { name: 'weekly-report', description: '週報を書くとき', body: '手順' };
    expect((await call(s, 'POST', '/extensions/skills', skill)).status).toBe(200);
    expect((await call(s, 'POST', '/extensions/skills', skill)).status).toBe(409);
    expect((await call(s, 'POST', '/extensions/skills', { ...skill, name: 'Bad Name' })).status).toBe(400);
    expect(await (await call(s, 'GET', '/extensions/skills/weekly-report')).json()).toEqual(skill);
    expect((await call(s, 'GET', '/extensions/skills/missing')).status).toBe(404);

    const changed = { ...skill, body: '新しい手順' };
    expect((await call(s, 'PUT', '/extensions/skills/weekly-report', changed)).status).toBe(200);
    expect(s.store.extensions().skills).toEqual([changed]);
    expect((await call(s, 'PUT', '/extensions/skills/other', { ...changed, name: 'other' })).status).toBe(404);
    expect((await call(s, 'PUT', '/extensions/skills/weekly-report', { ...changed, name: 'renamed' })).status).toBe(
      400,
    );
  });
});

describe('the language', () => {
  it('says what a change came to in the language the owner picked', async () => {
    const s = started();
    s.store.setLanguage('en');
    const missing = await call(s, 'DELETE', '/extensions/mcp-servers/nothing');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'There is no MCP server "nothing".' });
    s.store.setLanguage('ja');
    expect(await (await call(s, 'DELETE', '/extensions/mcp-servers/nothing')).json()).toEqual({
      error: 'MCP サーバー「nothing」はありません。',
    });
  });

  it('names the default model in the language the owner picked', async () => {
    const s = started();
    const label = async () =>
      ((await (await call(s, 'GET', '/conversations/c1/models')).json()) as { defaultLabel: string }).defaultLabel;
    expect(await label()).toBe('既定');
    s.store.setLanguage('en');
    expect(await label()).toBe('Default');
  });

  it('is English until the owner picks another, and is kept for the voice to read', async () => {
    current = setup(new FakeHarness(), { language: null });
    const s = current;
    expect((await call(s, 'GET', '/language', undefined, { host: HOST })).status).toBe(401);
    expect(await (await call(s, 'GET', '/language')).json()).toEqual({
      language: 'en',
      languages: { en: 'English', ja: '日本語' },
    });
    expect((await call(s, 'PUT', '/language', { language: 'fr' })).status).toBe(400);
    expect((await call(s, 'PUT', '/language', { language: 'ja' })).status).toBe(200);
    expect(s.store.language()).toBe('ja');
    expect(((await (await call(s, 'GET', '/language')).json()) as { language: string }).language).toBe('ja');
  });

  it('reads what an added server offers for its page, and says when it cannot be reached', async () => {
    const asked: string[] = [];
    const s = started({
      inspect: async (entry) => {
        asked.push(entry.name);
        if (entry.name === 'down') throw new Error('connect ECONNREFUSED');
        return { tools: [{ name: 'search', description: 'Searches notes' }], resources: [] };
      },
    });
    s.store.setMcpServer({ ...notes, type: 'http', headers: {} });
    s.store.setMcpServer({ ...notes, name: 'down', type: 'http', headers: {} });
    const inside = await call(s, 'GET', '/extensions/mcp-servers/notes/inside');
    expect(inside.status).toBe(200);
    expect(await inside.json()).toEqual({ tools: [{ name: 'search', description: 'Searches notes' }], resources: [] });
    const down = await call(s, 'GET', '/extensions/mcp-servers/down/inside');
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual({ unreachable: 'connect ECONNREFUSED' });
    expect((await call(s, 'GET', '/extensions/mcp-servers/gone/inside')).status).toBe(404);
    expect((await call(s, 'GET', '/extensions/mcp-servers/no%20such/inside')).status).toBe(400);
    expect(asked).toEqual(['notes', 'down']);
    const outside = await call(s, 'GET', '/extensions/mcp-servers/notes/inside', undefined, { host: HOST });
    expect(outside.status).toBe(401);
  });

  it('lists a plugin’s servers and sets their tools one by one, kept apart from the servers the owner added', async () => {
    const plugin = mkdtempSync(join(tmpdir(), 'plugin-'));
    folders.push(plugin);
    mkdirSync(join(plugin, '.claude-plugin'));
    writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'memory' }));
    writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { memory: { command: 'node' } } }));
    const inspected: string[] = [];
    const s = started({
      inspect: async (entry) => {
        inspected.push(`${entry.name}:${entry.type === 'stdio' ? entry.command : ''}`);
        return { tools: [{ name: 'rg' }], resources: [] };
      },
      pluginServers: (_dir, store) => {
        const permissions = new ToolPermissions({
          extensions: store,
          settings: store,
          pluginDirs: () => [plugin],
          quietDirs: () => [plugin],
        });
        return {
          permissions,
          entry: (name) =>
            name === 'plugin_memory_memory' ? { name, type: 'stdio', command: 'node', args: [] } : null,
        };
      },
    });
    const listed = async () =>
      ((await (await call(s, 'GET', '/extensions')).json()) as { pluginServers: unknown }).pluginServers;
    // Offered without asking: every tool runs without a card until the owner sets them.
    expect(await listed()).toEqual([{ name: 'plugin_memory_memory', plugin: 'memory', allowed: ['*'] }]);

    expect((await call(s, 'GET', '/extensions/plugin-servers/plugin_memory_memory/inside')).status).toBe(200);
    expect(inspected).toEqual(['plugin_memory_memory:node']);
    expect((await call(s, 'GET', '/extensions/plugin-servers/plugin_other_x/inside')).status).toBe(404);

    expect((await call(s, 'DELETE', '/extensions/plugin-servers/plugin_memory_memory/allowed/*')).status).toBe(200);
    expect(await listed()).toEqual([{ name: 'plugin_memory_memory', plugin: 'memory', allowed: [] }]);
    expect(
      (await call(s, 'POST', '/extensions/plugin-servers/plugin_memory_memory/allowed', { tool: 'rg' })).status,
    ).toBe(200);
    expect(await listed()).toEqual([{ name: 'plugin_memory_memory', plugin: 'memory', allowed: ['rg'] }]);
    expect(s.store.extensions().mcpServers).toEqual([]);
    expect((await call(s, 'POST', '/extensions/plugin-servers/notes/allowed', { tool: 'rg' })).status).toBe(400);
  });
});
