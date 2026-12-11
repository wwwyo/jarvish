import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  claudePluginsDir,
  ownedPlugins,
  PLUGIN_SERVER_NAME,
  pluginMcpServers,
  Plugins,
  pluginServers,
} from '../../wrapper/plugins.ts';
import { ledger, ledgerRoutes } from '../../wrapper/setting-ledger.ts';
import { Setup } from '../../wrapper/setup.ts';
import { wordsFor } from '../../wrapper/words/index.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'jarvis-plugins-'));
  folders.push(made);
  return made;
}

function write(path: string, content: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
}

function marketplace(into: string, plugin = 'notes'): void {
  write(join(into, '.claude-plugin', 'marketplace.json'), {
    name: plugin,
    owner: { name: 'someone' },
    plugins: [{ name: plugin, source: './integrations/claude-code' }],
  });
  write(join(into, 'integrations', 'claude-code', '.claude-plugin', 'plugin.json'), { name: plugin, version: '1.0.0' });
  write(join(into, 'integrations', 'claude-code', '.mcp.json'), {
    mcpServers: { [plugin]: { command: 'node', args: [`${'$'}{CLAUDE_PLUGIN_ROOT}/server/main.mjs`] } },
  });
}

function memoryStore() {
  const kept = new Map<string, string>();
  return {
    kept,
    setting: (key: string) => kept.get(key) ?? null,
    setSetting: (key: string, value: string) => void kept.set(key, value),
  };
}

function ownersClaudeCode(): { dir: string; installs: string } {
  const dir = folder();
  const installs = join(dir, 'cache');
  const at = (name: string) => {
    const path = join(installs, name);
    write(join(path, '.claude-plugin', 'plugin.json'), { name, description: `${name} does things` });
    return path;
  };
  write(join(dir, 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'formatter@tools': [{ scope: 'user', installPath: at('formatter'), version: '2.1.0' }],
      'only-here@tools': [{ scope: 'project', installPath: at('only-here'), projectPath: '/some/project' }],
      'gone@tools': [{ scope: 'user', installPath: join(installs, 'gone') }],
      'notes@tools': [{ scope: 'user', installPath: at('notes') }],
    },
  });
  return { dir, installs };
}

function plugins(options: { harness?: string } = {}) {
  const store = memoryStore();
  const owner = ownersClaudeCode();
  const made = new Plugins({ store, claudePluginsDir: owner.dir, harness: options.harness ?? 'claude-code' });
  return { made, store, owner };
}

describe("the owner's own Claude Code's plugins", () => {
  it('lists those installed for every folder that are still there, read only', () => {
    const { dir, installs } = ownersClaudeCode();
    const before = readFileSync(join(dir, 'installed_plugins.json'), 'utf8');
    expect(ownedPlugins(dir)).toEqual([
      {
        id: 'formatter@tools',
        name: 'formatter',
        marketplace: 'tools',
        version: '2.1.0',
        description: 'formatter does things',
        path: join(installs, 'formatter'),
      },
      {
        id: 'notes@tools',
        name: 'notes',
        marketplace: 'tools',
        description: 'notes does things',
        path: join(installs, 'notes'),
      },
    ]);
    expect(readFileSync(join(dir, 'installed_plugins.json'), 'utf8')).toBe(before);
  });

  it('reads the older file, one install per plugin', () => {
    const dir = folder();
    const path = join(dir, 'cache', 'formatter');
    mkdirSync(path, { recursive: true });
    write(join(dir, 'installed_plugins.json'), {
      version: 1,
      plugins: { 'formatter@tools': { installPath: path, version: '1.0.0' } },
    });
    expect(ownedPlugins(dir).map((plugin) => plugin.id)).toEqual(['formatter@tools']);
  });

  it('finds nothing when Claude Code has no plugins, or the file is not what it expects', () => {
    const dir = folder();
    expect(ownedPlugins(dir)).toEqual([]);
    write(join(dir, 'installed_plugins.json'), 'not json');
    expect(ownedPlugins(dir)).toEqual([]);
  });

  it('carries none over until the owner ticks it', () => {
    const { made, owner } = plugins();
    const view = made.view();
    expect(view.chosen).toBe(false);
    expect(view.owned).toEqual([
      {
        id: 'formatter@tools',
        name: 'formatter',
        marketplace: 'tools',
        version: '2.1.0',
        description: 'formatter does things',
        on: false,
      },
      { id: 'notes@tools', name: 'notes', marketplace: 'tools', description: 'notes does things', on: false },
    ]);
    expect(made.dirs()).toEqual([]);
    made.set({ carried: ['formatter@tools', 'not-installed@x'] });
    expect(made.view().owned).toMatchObject([{ id: 'formatter@tools', on: true }, { on: false }]);
    expect(made.dirs()).toEqual([join(owner.installs, 'formatter')]);
  });

  it('never loads the same plugin twice', () => {
    const { made } = plugins();
    made.set({ carried: ['formatter@tools', 'formatter@tools', 'notes@tools'] });
    expect(made.dirs()).toEqual([expect.stringContaining('formatter'), expect.stringContaining('notes')]);
  });

  it('follows where Claude Code keeps its plugins', () => {
    expect(claudePluginsDir({ CLAUDE_CODE_PLUGIN_CACHE_DIR: '/cache' })).toBe('/cache');
    expect(claudePluginsDir({ CLAUDE_CONFIG_DIR: '/config' })).toBe(join('/config', 'plugins'));
    expect(claudePluginsDir({})).toMatch(/\.claude[/\\]plugins$/);
  });

  it('has nothing to carry over with another harness', () => {
    const { made } = plugins({ harness: 'pi' });
    expect(made.view()).toMatchObject({ harness: 'pi', owned: [] });
  });
});

describe("a plugin's MCP servers", () => {
  it('are named as Claude Code names them, with the plugin folder filled in', () => {
    const dir = folder();
    marketplace(dir);
    const plugin = join(dir, 'integrations', 'claude-code');
    expect(pluginMcpServers(plugin, join(dir, 'data'))).toEqual({
      plugin_notes_notes: { command: 'node', args: [join(plugin, 'server', 'main.mjs')] },
    });
  });

  it("read plugin.json's own servers, and give each plugin a data folder of Jarvis's", () => {
    const dir = folder();
    write(join(dir, '.claude-plugin', 'plugin.json'), {
      name: 'notes',
      mcpServers: { files: { command: 'notes', env: { HOME_DIR: `${'$'}{CLAUDE_PLUGIN_DATA}` } } },
    });
    const servers = pluginMcpServers(dir, join(dir, 'data'));
    expect(servers).toEqual({
      plugin_notes_files: { command: 'notes', env: { HOME_DIR: join(dir, 'data', 'notes') } },
    });
    expect(existsSync(join(dir, 'data', 'notes'))).toBe(true);
  });

  it('take .mcp.json first and what plugin.json declares over it, as Claude Code does', () => {
    const dir = folder();
    write(join(dir, '.claude-plugin', 'plugin.json'), { name: 'both', mcpServers: './extra.json' });
    write(join(dir, '.mcp.json'), { mcpServers: { a: { command: 'from-default' }, b: { command: 'default-b' } } });
    write(join(dir, 'extra.json'), { mcpServers: { b: { command: 'declared-b' } } });
    expect(pluginMcpServers(dir, dir)).toEqual({
      plugin_both_a: { command: 'from-default' },
      plugin_both_b: { command: 'declared-b' },
    });
  });

  it('keep a name the permission tools take, however long the plugin and server names are', () => {
    const dir = folder();
    const long = 'n'.repeat(150);
    write(join(dir, '.claude-plugin', 'plugin.json'), { name: long, mcpServers: { [long]: { command: 'notes' } } });
    const [name] = pluginServers(dir).map((server) => server.name);
    expect(name).toBe(`plugin_${long}_${long}`);
    expect(PLUGIN_SERVER_NAME.test(name ?? '')).toBe(true);
  });

  it('are none for a folder without them', () => {
    const dir = folder();
    write(join(dir, '.claude-plugin', 'plugin.json'), { name: 'quiet' });
    expect(pluginMcpServers(dir, dir)).toEqual({});
    expect(pluginMcpServers(folder(), dir)).toEqual({});
  });
});

function carriedRoute(made: Plugins, store: ReturnType<typeof memoryStore>) {
  const changed: string[] = [];
  const setup = new Setup(store, { keyKept: async () => 'absent' });
  const language = { language: () => 'en' as const, setLanguage: () => undefined };
  const app = ledgerRoutes({
    ledger: () => ledger({ language, setup: { setup, harness: 'claude-code', plugins: made } }),
    words: () => wordsFor('en'),
    changed: (key) => changed.push(key),
  });
  const put = (body: unknown) =>
    app.request('/carried_plugins', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { app, put, changed };
}

describe('the carried plugins setting', () => {
  it('answers the picks and keeps a change', async () => {
    const { made, store } = plugins();
    const { app, put, changed } = carriedRoute(made, store);
    expect(await (await app.request('/')).json()).toMatchObject({ carried_plugins: [] });
    const response = await put({ value: ['formatter@tools'] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ value: ['formatter@tools'] });
    expect(changed).toEqual(['carried_plugins']);
    expect(made.view()).toMatchObject({
      chosen: true,
      owned: [
        { id: 'formatter@tools', on: true },
        { id: 'notes@tools', on: false },
      ],
    });
  });

  it('refuses a change that is not one', async () => {
    const { made, store } = plugins();
    const { put, changed } = carriedRoute(made, store);
    for (const body of [{}, { value: ['memory'] }, { value: ['../../etc'] }, { value: 'formatter@tools' }, { x: 1 }]) {
      expect((await put(body)).status).toBe(400);
    }
    expect(changed).toEqual([]);
  });
});
