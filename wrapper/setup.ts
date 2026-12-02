// The owner's setup: what the first-run steps (app/Onboarding.tsx) and the settings window's Agent section
// choose. How Jarvis's Claude Code signs in (the owner's own Claude Code login, the default, or an Anthropic API key
// kept in the macOS Keychain), Code Mode, whether the owner already let Claude Code use the work folder, and
// whether the first-run steps were done. The owner's click in those windows is the yes, so these never ask on
// the card. The key itself only passes through here on its way into the Keychain: it is never kept, answered,
// logged or written to a file.
import { Hono } from 'hono';
import { z } from 'zod';
import type { ClaudeAuth, ClaudeSetup, CodeModeChoice } from './claude-code/harness.ts';
import type { McpServerEntry } from './extensions.ts';
import type { Keychain } from './keychain.ts';
import { type ClientId, type Share, shareable } from './share.ts';

/** Where the choices are kept (the wrapper's Store). */
export interface SettingStore {
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

const AUTH = 'claude-auth';
const CODE_MODE = 'claude-code-mode';
const FOLDER_TRUSTED = 'claude-folder-trusted';
const ONBOARDED = 'onboarded';

/** The setup choices, read where they are kept each time, so a change holds from the next message on. */
export class Setup implements ClaudeSetup {
  readonly #store: SettingStore;
  /** Code Mode when the owner never chose: `ask` when the wrapper turns it on, else `off`. */
  readonly #codeModeDefault: CodeModeChoice;
  /** Whether an API key is still kept (the Keychain); the owner can remove it outside Jarvis. */
  readonly #keyKept?: () => Promise<'kept' | 'absent' | 'unknown'>;
  /** Counts auth changes, so a lookup that started before one never undoes it. */
  #authChanges = 0;

  constructor(
    store: SettingStore,
    options: { codeModeDefault: boolean; keyKept?: () => Promise<'kept' | 'absent' | 'unknown'> },
  ) {
    this.#store = store;
    this.#codeModeDefault = options.codeModeDefault ? 'ask' : 'off';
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

  codeMode(): CodeModeChoice {
    const kept = this.#store.setting(CODE_MODE);
    return kept === 'on' || kept === 'off' ? kept : this.#codeModeDefault;
  }

  setCodeMode(on: boolean): void {
    this.#store.setSetting(CODE_MODE, on ? 'on' : 'off');
  }

  folderTrusted(): boolean {
    return this.#store.setting(FOLDER_TRUSTED) === 'yes';
  }

  setFolderTrusted(trusted: boolean): void {
    this.#store.setSetting(FOLDER_TRUSTED, trusted ? 'yes' : 'no');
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
}

export interface SetupRouteOptions {
  setup: Setup;
  keychain: Keychain;
  /** The harness the wrapper runs; the auth and Code Mode choices are Claude Code's. */
  harness: string;
  workDir: string;
  share?: Share;
  servers: () => readonly McpServerEntry[];
  mac?: MacAccess;
}

const setupBody = z
  .object({
    onboarded: z.boolean(),
    auth: z.enum(['subscription', 'api-key']),
    codeMode: z.boolean(),
    folderTrusted: z.boolean(),
  })
  .partial()
  .strict();

const keyBody = z.object({ key: z.string().max(400) }).strict();

const CLIENT_IDS = ['claude-code', 'codex', 'gemini', 'claude-desktop', 'cursor', 'opencode', 'kiro'] as const;
const shareBody = z.object({ server: z.string().min(1).max(200), clients: z.array(z.enum(CLIENT_IDS)).max(20) });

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
    apiKey: { available: keychain.available, stored: await keychain.stored() },
    codeMode: setup.codeMode() !== 'off',
    folderTrusted: setup.folderTrusted(),
    workDir: options.workDir,
  });

  app.get('/', async (c) => c.json(await answer()));

  app.put('/', async (c) => {
    const body = setupBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad setup' }, 400);
    const change = body.data;
    // The API key is only picked once one is kept, so Claude Code never starts on a helper with nothing to read.
    if (change.auth === 'api-key' && !(await keychain.stored())) return c.json({ error: 'no-api-key' }, 409);
    if (change.auth) setup.setAuth(change.auth);
    if (change.codeMode !== undefined) setup.setCodeMode(change.codeMode);
    if (change.folderTrusted !== undefined) setup.setFolderTrusted(change.folderTrusted);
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

  app.get('/share', (c) =>
    c.json({
      clients: options.share?.clients() ?? [],
      servers: options
        .servers()
        .filter(shareable)
        .map((entry) => ({ name: entry.name, command: [entry.command, ...(entry.args ?? [])].join(' ') })),
    }),
  );
  app.post('/share', async (c) => {
    if (!options.share) return c.text('not here', 404);
    const body = shareBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad share' }, 400);
    const entry = options.servers().find((each) => each.name === body.data.server);
    if (!entry || !shareable(entry)) return c.json({ error: 'no-such-server' }, 404);
    const results = await options.share.add(entry, body.data.clients as ClientId[]);
    return c.json({ results });
  });

  return app;
}
