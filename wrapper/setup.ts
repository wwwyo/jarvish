import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { Hono } from 'hono';
import { z } from 'zod';

import { type CommandModel, DEFAULT_COMMAND_MODEL, isCommandModel } from '../src/command-model.ts';
import { checkCommands, type Command, defaultCommands } from '../src/commands.ts';
import { dictationKeyFrom, type HeldKey } from '../src/dictation-key.ts';
import { DEFAULT_IDLE_MINUTES, IDLE_MINUTES, type IdleMinutes } from '../src/idle.ts';
import type { Language } from '../src/language.ts';
import { PERMISSION_MODES, type PermissionMode } from '../src/permission-mode.ts';
import type { ClaudeAuth, ClaudeSetup } from './claude-code/harness.ts';
import { MAX_OUTSIDE_COMMANDS, OUTSIDE_RULE, type OutsideRule } from './claude-code/outside-commands.ts';
import { MAX_HOSTS, NETWORK_HOST } from './claude-code/sandbox.ts';
import { FRAME_READ, type FrameRead, MAX_FRAME_READS } from './frame-fetch.ts';
import { KeptList } from './kept-list.ts';
import type { Keychain } from './keychain.ts';
import type { Plugins } from './plugins.ts';
import { wordsFor } from './words/index.ts';

export interface SettingStore {
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

const AUTH = 'claude-auth';
const ONBOARDED = 'onboarded';
const PERMISSION_MODE = 'claude-permission-mode';
const IDLE = 'conversation-idle-minutes';
const DICTATION = 'dictation';
const COMMANDS = 'dictation-commands';
const COMMAND_MODEL = 'dictation-command-model';
const DICTATION_KEY_SETTING = 'dictation-key';
const NETWORK_HOSTS = 'claude-network-hosts';
const OUTSIDE_COMMANDS = 'claude-outside-commands';
const FRAME_READS = 'frame-reads';

export class Setup implements ClaudeSetup {
  readonly #store: SettingStore;
  readonly #permissionMode: PermissionMode;
  readonly #keyKept?: () => Promise<'kept' | 'absent' | 'unknown'>;
  readonly #hosts: KeptList<string>;
  readonly #outside: KeptList<OutsideRule>;
  readonly frameReads: KeptList<FrameRead>;
  #authChanges = 0;

  constructor(
    store: SettingStore,
    options: {
      permissionMode?: PermissionMode;
      keyKept?: () => Promise<'kept' | 'absent' | 'unknown'>;
    } = {},
  ) {
    this.#store = store;
    this.#permissionMode = options.permissionMode ?? 'auto';
    this.#keyKept = options.keyKept;
    this.#hosts = new KeptList(store, NETWORK_HOSTS, NETWORK_HOST, MAX_HOSTS);
    this.#outside = new KeptList(store, OUTSIDE_COMMANDS, OUTSIDE_RULE, MAX_OUTSIDE_COMMANDS);
    this.frameReads = new KeptList(store, FRAME_READS, FRAME_READ, MAX_FRAME_READS, 'drop-oldest');
  }

  async check(): Promise<void> {
    if (this.auth() !== 'api-key' || !this.#keyKept) return;
    const before = this.#authChanges;
    const presence = await this.#keyKept().catch(() => 'unknown' as const);
    if (presence === 'absent' && before === this.#authChanges) this.setAuth('subscription');
  }

  auth(): ClaudeAuth {
    return this.#store.setting(AUTH) === 'api-key' ? 'api-key' : 'subscription';
  }

  setAuth(auth: ClaudeAuth): void {
    this.#authChanges += 1;
    this.#store.setSetting(AUTH, auth);
  }

  permissionMode(): PermissionMode {
    const kept = this.#store.setting(PERMISSION_MODE);
    return PERMISSION_MODES.find((mode) => mode === kept) ?? this.#permissionMode;
  }

  setPermissionMode(mode: PermissionMode): void {
    this.#store.setSetting(PERMISSION_MODE, mode);
  }

  idleMinutes(): IdleMinutes {
    const kept = this.#store.setting(IDLE);
    return IDLE_MINUTES.find((minutes) => String(minutes) === kept) ?? DEFAULT_IDLE_MINUTES;
  }

  setIdleMinutes(minutes: IdleMinutes): void {
    this.#store.setSetting(IDLE, String(minutes));
  }

  dictation(): boolean {
    return this.#store.setting(DICTATION) !== 'off';
  }

  setDictation(on: boolean): void {
    this.#store.setSetting(DICTATION, on ? 'on' : 'off');
  }

  dictationKey(): HeldKey[] {
    const kept = this.#store.setting(DICTATION_KEY_SETTING);
    return dictationKeyFrom(kept === null ? null : parsedJson(kept));
  }

  setDictationKey(keys: HeldKey[]): void {
    this.#store.setSetting(DICTATION_KEY_SETTING, JSON.stringify(keys));
  }

  commands(language: Language): Command[] {
    const kept = this.#store.setting(COMMANDS);
    const checked = kept === null ? null : checkCommands(parsedJson(kept));
    return checked?.ok ? checked.commands : defaultCommands(wordsFor(language).commands.send);
  }

  setCommands(commands: Command[]): void {
    this.#store.setSetting(COMMANDS, JSON.stringify(commands));
  }

  commandModel(): CommandModel {
    const kept = this.#store.setting(COMMAND_MODEL);
    return isCommandModel(kept) ? kept : DEFAULT_COMMAND_MODEL;
  }

  setCommandModel(model: CommandModel): void {
    this.#store.setSetting(COMMAND_MODEL, model);
  }

  networkHosts(): string[] {
    return this.#hosts.items();
  }

  allowHost(host: string): 'added' | 'already' | 'full' | 'invalid' {
    return this.#hosts.add(host);
  }

  removeHost(host: string): boolean {
    return this.#hosts.remove(host);
  }

  outsideCommands(): OutsideRule[] {
    return this.#outside.items();
  }

  allowOutsideCommand(rule: OutsideRule): 'added' | 'already' | 'full' | 'invalid' {
    return this.#outside.add(rule);
  }

  removeOutsideCommand(rule: OutsideRule): boolean {
    return this.#outside.remove(rule);
  }

  onboarded(): boolean {
    return this.#store.setting(ONBOARDED) === 'yes';
  }

  setOnboarded(done: boolean): void {
    this.#store.setSetting(ONBOARDED, done ? 'yes' : 'no');
  }
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export interface MacAccess {
  accessibility(): Promise<'granted' | 'missing' | 'unknown'>;
  guide(): Promise<boolean>;
  folders?(): Promise<FolderAccess>;
}

export const MAC_FOLDERS = { desktop: 'Desktop', documents: 'Documents', downloads: 'Downloads' } as const;
export type MacFolder = keyof typeof MAC_FOLDERS;
export type FolderAccess = Record<MacFolder, 'granted' | 'denied' | 'missing'>;

export async function askFolders(
  home: string,
  read: (path: string) => Promise<unknown> = (path) => readdir(path),
): Promise<FolderAccess> {
  const access = {} as FolderAccess;
  for (const [key, name] of Object.entries(MAC_FOLDERS) as [MacFolder, string][]) {
    try {
      await read(join(home, name));
      access[key] = 'granted';
    } catch (error) {
      access[key] = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'denied';
    }
  }
  return access;
}

export interface SetupRouteOptions {
  setup: Setup;
  keychain: Keychain;
  harness: string;
  mac?: MacAccess;
  plugins?: Plugins;
}

const setupBody = z
  .object({
    onboarded: z.boolean(),
    auth: z.enum(['subscription', 'api-key']),
  })
  .partial()
  .strict();

const keyBody = z.object({ key: z.string().max(400) }).strict();
const hostBody = z.object({ host: NETWORK_HOST }).strict();

export function setupRoutes(options: SetupRouteOptions): Hono {
  const { setup, keychain } = options;
  const app = new Hono();

  const answer = async () => {
    await setup.check();
    return answerNow();
  };
  const answerNow = async () => ({
    onboarded: setup.onboarded(),
    harness: options.harness,
    auth: setup.auth(),
    permissionMode: setup.permissionMode(),
    idleMinutes: setup.idleMinutes(),
    networkHosts: setup.networkHosts(),
    outsideCommands: setup.outsideCommands(),
    frameReads: setup.frameReads.items(),
    apiKey: { available: keychain.available, stored: await keychain.stored() },
  });

  app.get('/', async (c) => c.json(await answer()));

  app.put('/', async (c) => {
    const body = setupBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad setup' }, 400);
    const change = body.data;
    if (change.auth === 'api-key' && !(await keychain.stored())) return c.json({ error: 'no-api-key' }, 409);
    if (change.auth) setup.setAuth(change.auth);
    if (change.onboarded !== undefined) setup.setOnboarded(change.onboarded);
    return c.json(await answer());
  });

  app.put('/api-key', async (c) => {
    if (!keychain.available) return c.json({ error: 'no-keychain' }, 501);
    const body = keyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'not-a-key' }, 400);
    if (!(await keychain.save(body.data.key))) return c.json({ error: 'not-kept' }, 400);
    return c.json(await answer());
  });

  app.delete('/api-key', async (c) => {
    const removed = await keychain.remove();
    if (!removed) return c.json({ error: 'not-removed' }, 500);
    if (setup.auth() === 'api-key') setup.setAuth('subscription');
    return c.json(await answer());
  });

  app.post('/network-hosts', async (c) => {
    const body = hostBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'not-a-host' }, 400);
    if (setup.allowHost(body.data.host) === 'full') return c.json({ error: 'too-many-hosts' }, 409);
    return c.json(await answer());
  });

  app.delete('/network-hosts/:host', async (c) => {
    const host = NETWORK_HOST.safeParse(c.req.param('host'));
    if (!host.success) return c.json({ error: 'not-a-host' }, 400);
    if (!setup.removeHost(host.data)) return c.json({ error: 'no-such-host' }, 404);
    return c.json(await answer());
  });

  app.delete('/outside-commands', async (c) => {
    const rule = OUTSIDE_RULE.safeParse(await c.req.json().catch(() => null));
    if (!rule.success) return c.json({ error: 'not-a-command' }, 400);
    if (!setup.removeOutsideCommand(rule.data)) return c.json({ error: 'no-such-command' }, 404);
    return c.json(await answer());
  });

  app.delete('/frame-reads', async (c) => {
    const read = FRAME_READ.safeParse(await c.req.json().catch(() => null));
    if (!read.success) return c.json({ error: 'not-a-read' }, 400);
    if (!setup.frameReads.remove(read.data)) return c.json({ error: 'no-such-read' }, 404);
    return c.json(await answer());
  });

  app.get('/mac', async (c) => c.json({ accessibility: (await options.mac?.accessibility()) ?? 'unknown' }));
  app.post('/mac/guide', async (c) => {
    if (!options.mac) return c.text('not here', 404);
    return (await options.mac.guide()) ? c.body(null, 204) : c.json({ error: 'guide-failed' }, 502);
  });
  app.post('/mac/folders', async (c) => {
    if (!options.mac?.folders) return c.text('not here', 404);
    return c.json({ folders: await options.mac.folders() });
  });

  const plugins = options.plugins;
  if (plugins) app.get('/plugins', (c) => c.json(plugins.view()));

  return app;
}
