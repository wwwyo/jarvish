import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import { APP_SETTING_KEYS, type AppSettingsNow } from '../../src/app-settings.ts';
import type { Effort } from '../../src/effort.ts';
import { STORAGE_KEYS } from '../../src/storage-keys.ts';
import { Always } from '../../wrapper/always.ts';
import { NO_SCREEN } from '../../wrapper/app-calls.ts';
import { DebugSettings } from '../../wrapper/debug.ts';
import { Keychain } from '../../wrapper/keychain.ts';
import { Dreamer } from '../../wrapper/memory/dreamer.ts';
import { Memory } from '../../wrapper/memory/memory.ts';
import { Plugins } from '../../wrapper/plugins.ts';
import { ledger, SETTING_KEYS } from '../../wrapper/setting-ledger.ts';
import { NATIVE, type Reach, ROUTES, STORED } from '../../wrapper/setting-reach.ts';
import { Setup as SetupState } from '../../wrapper/setup.ts';
import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { en } from '../../wrapper/words/index.ts';
import {
  clientHeaders,
  eventsOf,
  FakeHarness,
  fakeLegacyHeaderSecrets,
  HOST,
  type Setup,
  setup,
  waitFor,
} from './helpers.ts';

class ModelHarness extends FakeHarness {
  readonly models = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }];
  efforts(): readonly Effort[] {
    return ['low', 'high'];
  }
}

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'ALL']);

const REACHES: Reach[] = [...Object.values(ROUTES), ...Object.values(NATIVE), ...Object.values(STORED)];

function nativeCommands(): string[] {
  const main = readFileSync(join(import.meta.dirname, '../../src-tauri/src/main.rs'), 'utf8');
  const list = /generate_handler!\[([^\]]*)\]/.exec(main)?.[1];
  if (!list) throw new Error('no generate_handler! in main.rs');
  return list
    .split(',')
    .map((each) => each.trim().split('::').at(-1) ?? '')
    .filter(Boolean);
}

const PANEL_NOW: AppSettingsNow = {
  values: { transcription_model: 'parakeet', start_at_login: false },
  models: [
    { id: 'parakeet', name: 'Parakeet', installed: true },
    { id: 'haas', name: 'Haas', installed: false },
  ],
};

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
    legacyHeaderSecrets: fakeLegacyHeaderSecrets().legacy,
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
        rewrite: 'allow',
      },
    },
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

function answerAsPanel(s: Setup, answer: (call: unknown) => object): () => void {
  return s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
    if (event.type !== 'app-call') return;
    void s.app.request(`/conversations/c1/app-calls/${event.callId}`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(answer(event.call)),
    });
  });
}

async function settableKeys(client: Client): Promise<string[]> {
  const tool = (await client.listTools()).tools.find((listed) => listed.name === 'setting_set');
  const schema = tool?.inputSchema.properties?.setting as { oneOf?: { properties: { key: { const: string } } }[] };
  return (schema.oneOf ?? []).map((option) => option.properties.key.const).sort();
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content as { type: string; text: string }[]).map((part) => part.text).join('\n');
}

async function settingsText(client: Client): Promise<string> {
  return textOf(await client.callTool({ name: 'settings_read', arguments: {} }));
}

describe('what Jarvis can reach of what the owner can change', () => {
  it('names every write route, with no row left for a route that is gone', async () => {
    const { s, client } = await everything();
    const routes = writeRoutes(s);
    expect(routes.filter((route) => !(route in ROUTES))).toEqual([]);
    expect(Object.keys(ROUTES).filter((route) => !routes.includes(route))).toEqual([]);
    await client.close();
  });

  it('names every native command of the app, with no row left for a command that is gone', () => {
    const commands = nativeCommands();
    expect(commands.length).toBeGreaterThan(10);
    expect(commands.filter((command) => !(command in NATIVE))).toEqual([]);
    expect(Object.keys(NATIVE).filter((command) => !commands.includes(command))).toEqual([]);
  });

  it('names every key the app keeps in its storage', () => {
    expect(Object.keys(STORED).sort()).toEqual([...STORAGE_KEYS].sort());
  });

  it('has a tool for every route, command and stored key Jarvis reaches, and a setting for every setting row', async () => {
    const { client } = await everything();
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    const named = REACHES.flatMap((reach) => ('tools' in reach ? reach.tools : []));
    expect(named.filter((name) => !tools.includes(name))).toEqual([]);
    const settings = REACHES.flatMap((reach) => ('setting' in reach ? [reach.setting] : []));
    const known: string[] = [...SETTING_KEYS, ...APP_SETTING_KEYS];
    expect(settings.filter((key) => !known.includes(key))).toEqual([]);
    await client.close();
  });

  it('lets setting_set change every setting, and settings_read show each', async () => {
    const { s, client } = await everything();
    expect(await settableKeys(client)).toEqual([...SETTING_KEYS, ...APP_SETTING_KEYS].sort());
    const stop = answerAsPanel(s, () => ({ now: PANEL_NOW }));
    const text = await settingsText(client);
    stop();
    for (const key of [...SETTING_KEYS, ...APP_SETTING_KEYS]) expect(text).toMatch(new RegExp(`^${key}: `, 'm'));
    expect(text).toMatch(/^transcription_model: "parakeet" \(choices: parakeet; downloaded first .*: haas\)$/m);
    await client.close();
  });

  it("leaves out Claude Code's own settings under Pi", async () => {
    const { client } = await everything('pi');
    const only = ['carried_plugins', 'permission_mode'];
    expect(await settableKeys(client)).toEqual(
      [...SETTING_KEYS.filter((key) => !only.includes(key)), ...APP_SETTING_KEYS].sort(),
    );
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
      commands: [{ id: 'send', name: 'Send', description: '', on: false, action: { kind: 'send', key: 'return' } }],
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

  it("says the app's settings are unavailable while no screen is connected, and reads the rest", async () => {
    const { client } = await everything();
    const text = await settingsText(client);
    expect(text).toMatch(/^language: /m);
    expect(text).toContain(`${APP_SETTING_KEYS.join(', ')}: unavailable, they live in the app (${NO_SCREEN})`);
    const set = await client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'transcription_model', value: 'parakeet' } },
    });
    expect(set.isError).toBe(true);
    expect(textOf(set)).toBe(`transcription_model did not change: ${NO_SCREEN}`);
    await client.close();
  });

  it("changes the app's settings through the panel, asking on the card before opening at login", async () => {
    const { s, client } = await everything();
    const calls: unknown[] = [];
    let now = structuredClone(PANEL_NOW);
    const stop = answerAsPanel(s, (call) => {
      calls.push(call);
      const set = (
        call as { method: string; setting?: { key: 'transcription_model' | 'start_at_login'; value: unknown } }
      ).setting;
      if (set) now = { ...now, values: { ...now.values, [set.key]: set.value } };
      return { now };
    });
    const model = await client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'transcription_model', value: 'parakeet' } },
    });
    expect(textOf(model)).toBe('transcription_model is "parakeet" from the next time the user speaks.');
    expect(calls).toEqual([{ method: 'set', setting: { key: 'transcription_model', value: 'parakeet' } }]);

    const denied = client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'start_at_login', value: true } },
    });
    const w = s.conversations.words();
    expect(await answerLast(s, 'deny', 1)).toBe(w.ask(w.step.startAtLogin(true)));
    expect((await denied).isError).toBe(true);
    expect(now.values.start_at_login).toBe(false);

    const allowed = client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'start_at_login', value: true } },
    });
    await answerLast(s, 'allow', 2);
    expect(textOf(await allowed)).toBe('start_at_login is true from the next login.');
    expect(calls.at(-1)).toEqual({ method: 'set', setting: { key: 'start_at_login', value: true } });
    stop();
    await client.close();
  });

  it('passes on what the panel refuses, such as a model that is not downloaded', async () => {
    const { s, client } = await everything();
    const stop = answerAsPanel(s, () => ({ error: 'Haas is not downloaded.' }));
    const set = await client.callTool({
      name: 'setting_set',
      arguments: { setting: { key: 'transcription_model', value: 'haas' } },
    });
    stop();
    expect(set.isError).toBe(true);
    expect(textOf(set)).toBe('transcription_model did not change: Haas is not downloaded.');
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
