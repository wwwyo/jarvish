import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { Effort } from '../../src/effort.ts';
import { Always } from '../../wrapper/always.ts';
import { DebugSettings } from '../../wrapper/debug.ts';
import { Keychain } from '../../wrapper/keychain.ts';
import { Dreamer } from '../../wrapper/memory/dreamer.ts';
import { Memory } from '../../wrapper/memory/memory.ts';
import { Plugins } from '../../wrapper/plugins.ts';
import { ledger, SETTING_KEYS } from '../../wrapper/setting-ledger.ts';
import { ROUTES } from '../../wrapper/setting-reach.ts';
import { Setup as SetupState } from '../../wrapper/setup.ts';
import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { en } from '../../wrapper/words/index.ts';
import { clientHeaders, eventsOf, FakeHarness, fakeSecrets, HOST, type Setup, setup, waitFor } from './helpers.ts';

class ModelHarness extends FakeHarness {
  readonly models = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }];
  efforts(): readonly Effort[] {
    return ['low', 'high'];
  }
}

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'ALL']);

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function checkout(dir: string): string {
  const repo = join(dir, 'jarvish');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'jarvish' }));
  writeFileSync(join(repo, 'scripts', 'desktop-restart.ts'), '');
  return repo;
}

function ownersPlugins(dir: string): string {
  const plugins = join(dir, 'claude-plugins');
  const formatter = join(plugins, 'cache', 'formatter');
  mkdirSync(join(formatter, '.claude-plugin'), { recursive: true });
  writeFileSync(join(formatter, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'formatter' }));
  writeFileSync(
    join(plugins, 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'formatter@tools': [{ scope: 'user', installPath: formatter }] } }),
  );
  return plugins;
}

async function everything(name: 'claude-code' | 'pi' = 'claude-code') {
  const harness = new ModelHarness();
  harness.onSend = (context, turnId) => context.emit({ type: 'turn-end', turnId, reason: 'completed' });
  current = setup(harness, {
    works: true,
    inbox: true,
    schedules: true,
    always: (dir) => new Always({ dataDir: dir, servers: () => [] }),
    memory: (dir, store) => {
      const memory = new Memory(join(dir, 'memory'), { git: false });
      return { memory, dreamer: new Dreamer({ memory, store, judge: async () => ({}) }) };
    },
    setup: (dir, store) => ({
      setup: new SetupState(store),
      keychain: new Keychain({ available: false, run: async () => 1 }),
      harness: name,
      mac: {
        accessibility: async () => 'unknown',
        guide: async () => false,
        folders: async () => ({ desktop: 'granted', documents: 'granted', downloads: 'granted' }),
        microphone: async () => 'granted',
      },
      plugins: new Plugins({ store, claudePluginsDir: ownersPlugins(dir), harness: name }),
    }),
    debug: (dir, store, conversations) => {
      const settings = new DebugSettings(store, {
        defaultRepo: checkout(dir),
        changed: () => conversations.refreshTools(),
      });
      settings.setOn(true);
      return { settings, dataDir: dir, platform: 'darwin' };
    },
    pluginServers: (_dir, store) => ({
      permissions: new ToolPermissions({ extensions: store, settings: store, pluginDirs: () => [] }),
      entry: () => null,
    }),
    inspect: async () => ({ tools: [], resources: [] }),
    signIn: {
      status: async () => ({ state: 'signed-in' }),
      start: async () => ({ state: 'signed-in' }),
      code: () => true,
    },
    mcpSecrets: fakeSecrets().secrets,
    control: {
      desktop: async () => ({ ok: true, data: {} }),
      browser: async () => ({ ok: true, data: null }),
      browserMode: 'own',
      openUrl: async () => ({ ok: true, data: null }),
      installedApps: async () => ({ ok: true, data: [] }),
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
    dictation: { tidy: async ({ text }) => ({ text, tidied: false }), warm: () => undefined },
  });
  await current.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text: 'hi', key: 'k1' }),
  });
  const context = harness.contexts[0];
  if (!context) throw new Error('no harness session');
  const client = new Client({ name: 'test', version: '0' });
  const s = current;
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

function isMiddleware(handler: (...args: never[]) => unknown): boolean {
  return handler.length >= 2;
}

function writeRoutes(s: Setup): string[] {
  const seen = s.app.routes
    .filter((route) => WRITES.has(route.method) && !isMiddleware(route.handler))
    .map((route) => `${route.method} ${route.path}`);
  return [...new Set(seen)];
}

async function answerLast(s: Setup, choice: string, nth: number): Promise<string> {
  const action = await waitFor(() => eventsOf(s.store, 'c1').filter((event) => event.type === 'action')[nth - 1]);
  if (action.type !== 'action') throw new Error('no action');
  await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ choice }),
  });
  return action.question;
}

async function settableKeys(client: Client): Promise<string[]> {
  const tool = (await client.listTools()).tools.find((listed) => listed.name === 'setting_set');
  const schema = tool?.inputSchema.properties?.setting as { oneOf?: { properties: { key: { const: string } } }[] };
  return (schema.oneOf ?? []).map((option) => option.properties.key.const).sort();
}

async function settingsText(client: Client): Promise<string> {
  const read = await client.callTool({ name: 'settings_read', arguments: {} });
  return (read.content as { type: string; text: string }[]).map((part) => part.text).join('\n');
}

describe('what Jarvis can reach of what the owner can change', () => {
  it('names every write route, with no row left for a route that is gone', async () => {
    const { s, client } = await everything();
    const routes = writeRoutes(s);
    expect(routes.filter((route) => !(route in ROUTES))).toEqual([]);
    expect(Object.keys(ROUTES).filter((route) => !routes.includes(route))).toEqual([]);
    await client.close();
  });

  it("has a tool for every route Jarvis reaches, and setting_set for every setting's route", async () => {
    const { client } = await everything();
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    const named = Object.values(ROUTES).flatMap((reach) => ('tools' in reach ? reach.tools : []));
    expect(named.filter((name) => !tools.includes(name))).toEqual([]);
    const settings = Object.values(ROUTES).flatMap((reach) => ('setting' in reach ? [reach.setting] : []));
    expect(settings.filter((key) => !SETTING_KEYS.includes(key))).toEqual([]);
    await client.close();
  });

  it('lets setting_set change every setting, and settings_read show each', async () => {
    const { client } = await everything();
    expect(await settableKeys(client)).toEqual([...SETTING_KEYS].sort());
    const text = await settingsText(client);
    for (const key of SETTING_KEYS) expect(text).toMatch(new RegExp(`^${key}: `, 'm'));
    await client.close();
  });

  it("leaves out Claude Code's own settings under Pi", async () => {
    const { client } = await everything('pi');
    const only = ['carried_plugins', 'permission_mode'];
    expect(await settableKeys(client)).toEqual(SETTING_KEYS.filter((key) => !only.includes(key)).sort());
    const text = await settingsText(client);
    for (const key of only) expect(text).not.toMatch(new RegExp(`^${key}: `, 'm'));
    await client.close();
  });

  it('asks on the card, either way, before a setting that opens or widens what Jarvis may do', async () => {
    const { s, client } = await everything();
    const asking: Record<string, unknown> = {
      permission_mode: 'default',
      debug: { on: false },
      memory_folder: join(s.dir, 'elsewhere'),
      soul: 'Speak plainly.',
      carried_plugins: ['formatter@tools'],
      always_load: [{ server: 'notes', uri: 'notes:///me.md' }],
    };
    const values = async () =>
      (await (await s.app.request('/settings', { headers: clientHeaders() })).json()) as object;
    const before = await values();
    let nth = 0;
    for (const [key, value] of Object.entries(asking)) {
      const set = client.callTool({ name: 'setting_set', arguments: { setting: { key, value } } });
      nth += 1;
      expect(await answerLast(s, 'deny', nth)).toBeTruthy();
      expect((await set).isError, key).toBe(true);
    }
    expect(await values()).toEqual(before);
    const allowed = client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'debug', value: { on: false } } },
    });
    await answerLast(s, 'allow', nth + 1);
    expect((await allowed).isError).toBeFalsy();
    expect(await values()).toMatchObject({ debug: { on: false } });
    await client.close();
  });

  it('says on the card what a debug change gives, and nothing for a change of the checkout alone', () => {
    const kept = new Map<string, string>();
    const store = {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    };
    const debug = ledger({
      language: { language: () => 'en', setLanguage: () => undefined },
      debug: new DebugSettings(store),
    }).debug;
    if (debug === 'absent' || !debug.ask) throw new Error('no debug setting');
    expect(debug.ask({ repo: '/Users/me/jarvish' }, en).detail).toBe(en.setup.debugRepo);
    expect(debug.ask({ on: true, repo: '/Users/me/jarvish' }, en).detail).toBe(en.setup.debugOn);
    expect(debug.ask({ on: false }, en).detail).toBe(en.setup.debugOff);
  });
});
