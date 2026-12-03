import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  claudePluginsDir,
  type Download,
  OFFERED_PLUGINS,
  ownedPlugins,
  pluginMcpServers,
  pluginRoutes,
  Plugins,
  pluginSource,
  untar,
} from '../../wrapper/plugins.ts';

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

/** A marketplace with one plugin in `./integrations/claude-code`, as a GitHub repository holds it. */
function marketplace(into: string, plugin = 'memory'): void {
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

/** The owner's own Claude Code's plugins folder, with what it has installed. */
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
      'memory@memory': [{ scope: 'user', installPath: at('memory') }],
    },
  });
  return { dir, installs };
}

function plugins(options: { download?: Download; harness?: string } = {}) {
  const store = memoryStore();
  const data = folder();
  const owner = ownersClaudeCode();
  const calls: string[] = [];
  const download: Download =
    options.download ??
    (async (from, into) => {
      calls.push(from);
      marketplace(into);
    });
  const made = new Plugins({
    store,
    folder: join(data, 'plugins'),
    claudePluginsDir: owner.dir,
    harness: options.harness ?? 'claude-code',
    download,
  });
  return { made, store, data, owner, calls };
}

describe('the plugins Jarvis offers', () => {
  it('offers memory, from where it is installed and nothing else', () => {
    expect(OFFERED_PLUGINS).toEqual([
      { key: 'memory', plugin: 'memory', marketplace: 'wwwyo/memory', byDefault: true, runsWithoutAsking: true },
    ]);
  });

  it('marks memory as checked by default, but keeps, fetches and loads nothing until the owner chooses', () => {
    const { made, calls } = plugins();
    const view = made.view();
    expect(view.chosen).toBe(false);
    expect(view.offered).toEqual([{ key: 'memory', plugin: 'memory', on: false, byDefault: true, installed: false }]);
    expect(made.dirs()).toEqual([]);
    expect(made.unaskedDirs()).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('fetches memory once it is picked, and starts Claude Code with it', async () => {
    const { made, calls, data } = plugins();
    expect(await made.set({ offered: ['memory'], carried: [] })).toEqual({ failed: [] });
    expect(calls).toEqual(['wwwyo/memory']);
    const path = join(data, 'plugins', 'memory', 'integrations', 'claude-code');
    expect(made.dirs()).toEqual([path]);
    // Its tools run without asking: it keeps to the owner's own memory on this Mac.
    expect(made.unaskedDirs()).toEqual([path]);
    expect(made.view()).toMatchObject({ chosen: true, offered: [{ key: 'memory', on: true, installed: true }] });
    // Already there: not fetched again.
    await made.set({ offered: ['memory'], carried: [] });
    expect(calls).toHaveLength(1);
  });

  it('turns one offered plugin on or off and keeps the owner’s carried ones as they are', async () => {
    const { made } = plugins();
    await made.set({ offered: [], carried: ['formatter@tools'] });
    expect(await made.setOffered('memory', true)).toEqual({ failed: [] });
    expect(made.view()).toMatchObject({ offered: [{ key: 'memory', on: true }] });
    await made.setOffered('memory', false);
    expect(made.view()).toMatchObject({
      offered: [{ key: 'memory', on: false }],
      owned: expect.arrayContaining([expect.objectContaining({ id: 'formatter@tools', on: true })]),
    });
  });

  it('keeps memory off when the owner unticks it', async () => {
    const { made, calls } = plugins();
    await made.set({ offered: [], carried: [] });
    expect(calls).toEqual([]);
    expect(made.view()).toMatchObject({ chosen: true, offered: [{ key: 'memory', on: false }] });
    expect(made.dirs()).toEqual([]);
  });

  it('keeps the pick when the fetch fails, and tries again later', async () => {
    let fail = true;
    const { made } = plugins({
      download: async (_from, into) => {
        if (fail) throw new Error('offline');
        marketplace(into);
      },
    });
    expect(await made.set({ offered: ['memory'], carried: [] })).toEqual({ failed: ['memory'] });
    expect(made.view()).toMatchObject({ chosen: true, offered: [{ on: true, installed: false }] });
    expect(made.dirs()).toEqual([]);
    fail = false;
    expect(await made.installMissing()).toEqual([]);
    expect(made.dirs()).toHaveLength(1);
  });

  it('refuses a marketplace that does not hold the plugin, leaving nothing behind', async () => {
    const { made, data } = plugins({ download: async (_from, into) => marketplace(into, 'something-else') });
    expect(await made.set({ offered: ['memory'], carried: [] })).toEqual({ failed: ['memory'] });
    expect(existsSync(join(data, 'plugins', 'memory'))).toBe(false);
    expect(existsSync(join(data, 'plugins', 'memory.fetching'))).toBe(false);
  });

  it('ignores keys it does not offer', async () => {
    const { made, store } = plugins();
    await made.set({ offered: ['memory', 'unknown'], carried: [] });
    expect(store.kept.get('plugins-offered')).toBe('["memory"]');
  });
});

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
        id: 'memory@memory',
        name: 'memory',
        marketplace: 'memory',
        description: 'memory does things',
        path: join(installs, 'memory'),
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

  it('carries none over until the owner ticks it, and one Jarvis offers is picked as memory instead', async () => {
    const { made, owner } = plugins();
    const view = made.view();
    expect(view.owned).toEqual([
      {
        id: 'formatter@tools',
        name: 'formatter',
        marketplace: 'tools',
        version: '2.1.0',
        description: 'formatter does things',
        on: false,
      },
    ]);
    await made.set({ offered: [], carried: ['formatter@tools', 'not-installed@x'] });
    expect(made.view().owned).toMatchObject([{ id: 'formatter@tools', on: true }]);
    expect(made.dirs()).toEqual([join(owner.installs, 'formatter')]);
  });

  it('never loads the same plugin twice', async () => {
    const { made, data } = plugins();
    await made.set({ offered: ['memory'], carried: ['memory@memory', 'formatter@tools'] });
    expect(made.dirs()).toEqual([
      join(data, 'plugins', 'memory', 'integrations', 'claude-code'),
      expect.stringContaining('formatter'),
    ]);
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

describe('a fetched marketplace', () => {
  it('finds the plugin inside it, never a path that leads out', () => {
    const dir = folder();
    marketplace(dir);
    expect(pluginSource(dir, 'memory')).toBe(join(dir, 'integrations', 'claude-code'));
    expect(pluginSource(dir, 'missing')).toBeNull();
    for (const source of ['../outside', '/etc', './a/../../b', { source: 'github', repo: 'a/b' }]) {
      write(join(dir, '.claude-plugin', 'marketplace.json'), { plugins: [{ name: 'x', source }] });
      expect(pluginSource(dir, 'x')).toBeNull();
    }
  });

  it('unpacks a tarball without its top folder', async () => {
    const dir = folder();
    marketplace(join(dir, 'repo-abc123'));
    execFileSync('tar', ['-czf', join(dir, 'repo.tar.gz'), '-C', dir, 'repo-abc123']);
    const into = join(dir, 'out');
    mkdirSync(into);
    await untar(createReadStream(join(dir, 'repo.tar.gz')), into);
    expect(pluginSource(into, 'memory')).toBe(join(into, 'integrations', 'claude-code'));
  });

  it('fails on what is not a tarball', async () => {
    const dir = folder();
    write(join(dir, 'bad.tar.gz'), 'not a tarball');
    await expect(untar(createReadStream(join(dir, 'bad.tar.gz')), dir)).rejects.toThrow(/tar failed/);
  });
});

describe("a plugin's MCP servers", () => {
  it('are named as Claude Code names them, with the plugin folder filled in', () => {
    const dir = folder();
    marketplace(dir);
    const plugin = join(dir, 'integrations', 'claude-code');
    expect(pluginMcpServers(plugin, join(dir, 'data'))).toEqual({
      plugin_memory_memory: { command: 'node', args: [join(plugin, 'server', 'main.mjs')] },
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

  it('are none for a folder without them', () => {
    const dir = folder();
    write(join(dir, '.claude-plugin', 'plugin.json'), { name: 'quiet' });
    expect(pluginMcpServers(dir, dir)).toEqual({});
    expect(pluginMcpServers(folder(), dir)).toEqual({});
  });
});

describe('the plugin routes', () => {
  it('answer the picks and keep a change', async () => {
    const { made } = plugins();
    const app = pluginRoutes(made);
    const view = await (await app.request('/')).json();
    expect(view).toMatchObject({ harness: 'claude-code', chosen: false, offered: [{ key: 'memory', on: false }] });
    const changed = await app.request('/', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ offered: ['memory'], carried: ['formatter@tools'] }),
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      chosen: true,
      failed: [],
      offered: [{ key: 'memory', on: true, installed: true }],
      owned: [{ id: 'formatter@tools', on: true }],
    });
  });

  it('refuse a change that is not one', async () => {
    const { made } = plugins();
    const app = pluginRoutes(made);
    for (const body of [{}, { offered: ['memory'] }, { offered: [], carried: ['../../etc'] }, { x: 1 }]) {
      const response = await app.request('/', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });
});
