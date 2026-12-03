// The owner's setup: what the first-run steps (app/Onboarding.tsx) and the settings window's Agent section
// choose. How Jarvis's Claude Code signs in (the owner's own Claude Code login, the default, or an Anthropic API key
// kept in the macOS Keychain), its permission mode (auto unless the owner picks another), and whether the first-run
// steps were done. Code Mode is always on (unless
// JARVIS_CLAUDE_CODE_MODE=0) and the work folder is always trusted, so neither is a choice here. The owner's click
// in those windows is the yes, so these never ask on the card. Which memory Jarvis keeps is picked here too: its
// own (the memory plugin it offers, plugins.ts) or, with Claude Code, Claude Code's own auto memory. The key itself only passes through here on its way
// into the Keychain: it is never kept, answered, logged or written to a file.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { Hono } from 'hono';
import { z } from 'zod';

import { PERMISSION_MODES, type PermissionMode } from '../src/permission-mode.ts';
import type { ClaudeAuth, ClaudeSetup, CodeModeChoice, MemoryChoice } from './claude-code/harness.ts';
import type { Keychain } from './keychain.ts';
import { pluginRoutes, type Plugins } from './plugins.ts';

/** Where the choices are kept (the wrapper's Store). */
export interface SettingStore {
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

const AUTH = 'claude-auth';
const ONBOARDED = 'onboarded';
const PERMISSION_MODE = 'claude-permission-mode';
const MEMORY = 'memory';
/** The memory plugin Jarvis offers (plugins.ts). */
const MEMORY_PLUGIN = 'memory';

/** The memories the owner can pick with this harness: Claude Code's own only where Claude Code runs. */
export function memoryChoices(harness: string): MemoryChoice[] {
  return harness === 'claude-code' ? ['jarvis', 'claude-code'] : ['jarvis'];
}

/** The setup choices, read where they are kept each time, so a change holds from the next message on. */
export class Setup implements ClaudeSetup {
  readonly #store: SettingStore;
  /** Code Mode: on unless the wrapper turns it off (JARVIS_CLAUDE_CODE_MODE=0). */
  readonly #codeMode: CodeModeChoice;
  /** The permission mode until the owner picks one (JARVIS_CLAUDE_PERMISSION_MODE, else auto). */
  readonly #permissionMode: PermissionMode;
  /** Whether an API key is still kept (the Keychain); the owner can remove it outside Jarvis. */
  readonly #keyKept?: () => Promise<'kept' | 'absent' | 'unknown'>;
  /** Counts auth changes, so a lookup that started before one never undoes it. */
  #authChanges = 0;

  constructor(
    store: SettingStore,
    options: {
      codeMode: boolean;
      permissionMode?: PermissionMode;
      keyKept?: () => Promise<'kept' | 'absent' | 'unknown'>;
    },
  ) {
    this.#store = store;
    this.#codeMode = options.codeMode ? 'on' : 'off';
    this.#permissionMode = options.permissionMode ?? 'auto';
    this.#keyKept = options.keyKept;
  }

  /**
   * Goes back to the owner's own login when the API key is picked but no longer kept (removed in Keychain
   * Access), so Claude Code never starts on a helper with nothing to read.
   */
  async check(): Promise<void> {
    if (this.auth() !== 'api-key' || !this.#keyKept) return;
    const before = this.#authChanges;
    const presence = await this.#keyKept().catch(() => 'unknown' as const);
    // Only a key surely gone, and only when the owner picked nothing meanwhile; a failed lookup keeps the choice.
    if (presence === 'absent' && before === this.#authChanges) this.setAuth('subscription');
  }

  auth(): ClaudeAuth {
    return this.#store.setting(AUTH) === 'api-key' ? 'api-key' : 'subscription';
  }

  setAuth(auth: ClaudeAuth): void {
    this.#authChanges += 1;
    this.#store.setSetting(AUTH, auth);
  }

  /** On: Claude Code's own first-run question is answered yes by the wrapper. */
  codeMode(): CodeModeChoice {
    return this.#codeMode;
  }

  /** The owner's pick in the settings window, else the wrapper's default. */
  permissionMode(): PermissionMode {
    const kept = this.#store.setting(PERMISSION_MODE);
    return PERMISSION_MODES.find((mode) => mode === kept) ?? this.#permissionMode;
  }

  setPermissionMode(mode: PermissionMode): void {
    this.#store.setSetting(PERMISSION_MODE, mode);
  }

  /** The owner's pick, else Jarvis's own memory. */
  memory(): MemoryChoice {
    return this.#store.setting(MEMORY) === 'claude-code' ? 'claude-code' : 'jarvis';
  }

  setMemory(memory: MemoryChoice): void {
    this.#store.setSetting(MEMORY, memory);
  }

  onboarded(): boolean {
    return this.#store.setting(ONBOARDED) === 'yes';
  }

  setOnboarded(done: boolean): void {
    this.#store.setSetting(ONBOARDED, done ? 'yes' : 'no');
  }
}

/** The Mac's accessibility permission, read and guided to with agent-desktop (never granted by Jarvis). */
export interface MacAccess {
  accessibility(): Promise<'granted' | 'missing' | 'unknown'>;
  /** Opens System Settings where the owner switches it on; false when that failed. */
  guide(): Promise<boolean>;
  /** Reads the folders macOS guards, so it asks the owner about each now (macOS only). */
  folders?(): Promise<FolderAccess>;
}

/** The folders in the home folder that macOS asks about the first time an app reads them (Files and Folders). */
export const MAC_FOLDERS = { desktop: 'Desktop', documents: 'Documents', downloads: 'Downloads' } as const;
export type MacFolder = keyof typeof MAC_FOLDERS;
/** Per folder: it could be read, macOS (or the owner) refused it, or there is no such folder. */
export type FolderAccess = Record<MacFolder, 'granted' | 'denied' | 'missing'>;

/**
 * Lists each guarded folder once, so macOS asks the owner about it now, together, instead of the first time Claude
 * Code reaches into it. Only whether a folder could be read is answered: nothing in it is kept or passed on.
 */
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
  /** The harness the wrapper runs; the auth choice is Claude Code's. */
  harness: string;
  mac?: MacAccess;
  /** The Claude Code plugins Jarvis starts with (plugins.ts). */
  plugins?: Plugins;
}

const setupBody = z
  .object({
    onboarded: z.boolean(),
    auth: z.enum(['subscription', 'api-key']),
    permissionMode: z.enum(PERMISSION_MODES),
    memory: z.enum(['jarvis', 'claude-code']),
  })
  .partial()
  .strict();

const keyBody = z.object({ key: z.string().max(400) }).strict();

/** The setup's routes. app.ts checks the Host, the Origin and the install token first. */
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
    memory: setup.memory(),
    memories: memoryChoices(options.harness),
    apiKey: { available: keychain.available, stored: await keychain.stored() },
  });

  app.get('/', async (c) => c.json(await answer()));

  app.put('/', async (c) => {
    const body = setupBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad setup' }, 400);
    const change = body.data;
    // The API key is only picked once one is kept, so Claude Code never starts on a helper with nothing to read.
    if (change.auth === 'api-key' && !(await keychain.stored())) return c.json({ error: 'no-api-key' }, 409);
    if (change.auth) setup.setAuth(change.auth);
    if (change.permissionMode) setup.setPermissionMode(change.permissionMode);
    if (change.memory) {
      if (!memoryChoices(options.harness).includes(change.memory)) return c.json({ error: 'no-such-memory' }, 400);
      setup.setMemory(change.memory);
      // Jarvis's memory is its plugin: on with it, off with Claude Code's own. A fetch that fails is tried again at
      // the next start; the pick holds.
      await options.plugins?.setOffered(MEMORY_PLUGIN, change.memory === 'jarvis');
    }
    if (change.onboarded !== undefined) setup.setOnboarded(change.onboarded);
    return c.json(await answer());
  });

  // The key is taken once, handed to the Keychain, and never answered back: only whether one is kept.
  app.put('/api-key', async (c) => {
    if (!keychain.available) return c.json({ error: 'no-keychain' }, 501);
    const body = keyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'not-a-key' }, 400);
    if (!(await keychain.save(body.data.key))) return c.json({ error: 'not-kept' }, 400);
    return c.json(await answer());
  });

  // Letting the key go also goes back to the owner's own login, which needs no key.
  app.delete('/api-key', async (c) => {
    const removed = await keychain.remove();
    if (!removed) return c.json({ error: 'not-removed' }, 500);
    if (setup.auth() === 'api-key') setup.setAuth('subscription');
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

  if (options.plugins) app.route('/plugins', pluginRoutes(options.plugins));

  return app;
}
