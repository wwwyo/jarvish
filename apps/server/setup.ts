import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { type CommandModel, DEFAULT_COMMAND_MODEL, isCommandModel } from '@meow/shared/command-model.ts';
import { checkCommands, type Command, defaultCommands } from '@meow/shared/commands.ts';
import { dictationKeyFrom, type HeldKey } from '@meow/shared/dictation-key.ts';
import type { Language } from '@meow/shared/language.ts';
import { PERMISSION_MODES, type PermissionMode } from '@meow/shared/permission-mode.ts';
import { Hono } from 'hono';
import { z } from 'zod';

import type { ClaudeAuth, ClaudeSetup } from './claude-code/harness.ts';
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
const DICTATION = 'dictation';
const COMMANDS = 'dictation-commands';
const COMMAND_MODEL = 'dictation-command-model';
const DICTATION_KEY_SETTING = 'dictation-key';
const FRAME_READS = 'frame-reads';

export class Setup implements ClaudeSetup {
  readonly #store: SettingStore;
  readonly #permissionMode: PermissionMode;
  readonly #keyKept?: () => Promise<'kept' | 'absent' | 'unknown'>;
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
