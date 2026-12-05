import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Language } from '../../src/language.ts';
import type { Always } from '../../wrapper/always.ts';
import { type AppOptions, createApp } from '../../wrapper/app.ts';
import { AssistantNames } from '../../wrapper/assistant.ts';
import type { ControlSetup } from '../../wrapper/control/tools.ts';
import { Conversations } from '../../wrapper/conversations.ts';
import type { JarvisEvent } from '../../wrapper/events.ts';
import type { Harness, HarnessContext, HarnessSession } from '../../wrapper/harness.ts';
import type { AnswerReader } from '../../wrapper/jev.ts';
import { McpSecrets } from '../../wrapper/mcp-secrets.ts';
import type { SetupRouteOptions } from '../../wrapper/setup.ts';
import { Store } from '../../wrapper/store.ts';
import { VariableSecrets } from '../../wrapper/variables.ts';

export const PORT = 8790;
export const HOST = `127.0.0.1:${PORT}`;
export const CLIENT_TOKEN = 'client-token-for-tests';

/** A harness that answers every message with "echo: <words>" unless a test takes over. */
export class FakeHarness implements Harness {
  readonly name = 'fake';
  contexts: HarnessContext[] = [];
  sent: string[] = [];
  /** Words given to a turn at work (add). */
  added: string[] = [];
  aborted = 0;
  /** False: the harness says no turn is running to take words (add answers false). */
  canAdd = true;
  /** When set, called instead of echoing. */
  onSend: ((context: HarnessContext, turnId: string, text: string) => void) | null = null;
  /** When set, called with words given to a turn at work. */
  onAdd: ((context: HarnessContext, turnId: string, text: string) => void) | null = null;

  async start(context: HarnessContext): Promise<HarnessSession> {
    this.contexts.push(context);
    return {
      resumeId: `fake-${context.conversationId}`,
      send: async (turnId, text) => {
        this.sent.push(text);
        if (this.onSend) return this.onSend(context, turnId, text);
        context.emit({ type: 'text-delta', turnId, text: `echo: ${text}` });
        context.emit({ type: 'turn-end', turnId, reason: 'completed' });
      },
      add: async (turnId, text) => {
        if (!this.canAdd) return false;
        this.added.push(text);
        this.onAdd?.(context, turnId, text);
        return true;
      },
      abort: async () => {
        this.aborted++;
      },
      close: async () => {},
    };
  }
}

export interface Setup {
  app: ReturnType<typeof createApp>;
  conversations: Conversations;
  store: Store;
  dir: string;
  cleanup(): Promise<void>;
}

export function setup(
  harness: Harness,
  options: {
    askTimeoutMs?: number;
    readAnswer?: AnswerReader;
    control?: ControlSetup;
    /** The owner's pick; Japanese unless a test says otherwise, null to keep the wrapper's default (English). */
    language?: Language | null;
    signIn?: AppOptions['signIn'];
    /** Makes what Jarvis always loads, in the test's data folder. */
    always?: (dir: string, store: Store) => Always;
    /** The setup's routes (setup.ts), made with the test's store and data folder. */
    setup?: (dir: string, store: Store) => SetupRouteOptions;
    /** Reads what an added MCP server offers, for the settings window's page of it. */
    inspect?: AppOptions['inspect'];
    pluginServers?: (dir: string, store: Store) => AppOptions['pluginServers'];
    /** Debug mode (debug.ts), made with the test's store, data folder and conversations. */
    debug?: (dir: string, store: Store, conversations: Conversations) => AppOptions['debug'];
    /** Where header values the owner types are kept (a fake Keychain from fakeSecrets). */
    mcpSecrets?: McpSecrets;
    /** Where the variables' values are kept (a fake Keychain from fakeVariables); none off a Mac otherwise. */
    variables?: VariableSecrets;
    /** Debug mode's turn timings (timings.ts), on while this says so. */
    timings?: () => boolean;
  } = {},
): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-wrapper-'));
  const store = new Store(join(dir, 'jarvis.sqlite'));
  const language = options.language === undefined ? 'ja' : options.language;
  if (language) store.setLanguage(language);
  const conversations = new Conversations({
    store,
    harness,
    mcpUrl: `http://${HOST}/mcp`,
    askTimeoutMs: options.askTimeoutMs ?? 5_000,
    readAnswer: options.readAnswer,
    timings: options.timings,
  });
  const always = options.always?.(dir, store);
  const app = createApp({
    conversations,
    always,
    clientToken: CLIENT_TOKEN,
    port: PORT,
    vocabulary: store,
    language: store,
    extensions: store,
    assistant: new AssistantNames(store),
    allowedOrigins: [`http://${HOST}`],
    control: options.control,
    signIn: options.signIn,
    ...(options.inspect ? { inspect: options.inspect } : {}),
    ...(options.pluginServers ? { pluginServers: options.pluginServers(dir, store) } : {}),
    ...(options.setup ? { setup: options.setup(dir, store) } : {}),
    ...(options.debug ? { debug: options.debug(dir, store, conversations) } : {}),
    ...(options.mcpSecrets ? { mcpSecrets: options.mcpSecrets } : {}),
    variables: options.variables ?? new VariableSecrets({ available: false }),
  });
  return {
    app,
    conversations,
    store,
    dir,
    cleanup: async () => {
      await conversations.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function clientHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { host: HOST, authorization: `Bearer ${CLIENT_TOKEN}`, 'content-type': 'application/json', ...extra };
}

/** Events stored so far, without seq and time. */
export function eventsOf(store: Store, conversationId: string): JarvisEvent[] {
  return store.events(conversationId, 0).map(({ seq: _seq, at: _at, ...event }) => event as JarvisEvent);
}

export async function waitFor<T>(check: () => T | undefined | null | false, ms = 2_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * A Keychain in memory that answers the `security` commands mcp-secrets.ts runs: `-i` with an
 * add-generic-password line on its input, find-generic-password (with -w, the item's data) and
 * delete-generic-password. `kept` holds each server's item as `security` would print it.
 */
function fakeKeychain(options: { failSave?: boolean } = {}) {
  const kept = new Map<string, string>();
  const commands: string[][] = [];
  const accountOf = (args: readonly string[]) => args[args.indexOf('-a') + 1] ?? '';
  const run = async (args: readonly string[], input?: string) => {
    commands.push([...args]);
    if (args[0] === '-i') {
      const words = (input ?? '').trim().split(' ');
      if (options.failSave || words[0] !== 'add-generic-password') return 0;
      kept.set(accountOf(words), Buffer.from(words[words.indexOf('-X') + 1] ?? '', 'hex').toString('utf8'));
      return 0;
    }
    if (args[0] === 'find-generic-password') return kept.has(accountOf(args)) ? 0 : 44;
    if (args[0] === 'delete-generic-password') return kept.delete(accountOf(args)) ? 0 : 44;
    return 1;
  };
  const read = async (args: readonly string[]) => kept.get(accountOf(args)) ?? null;
  return { kept, commands, run, read };
}

export function fakeSecrets(options: { failSave?: boolean } = {}) {
  const { kept, commands, run, read } = fakeKeychain(options);
  return { secrets: new McpSecrets({ available: true, run, read }), kept, commands };
}

/** The same Keychain in memory for the variables (variables.ts): `kept` holds each variable's value by its name. */
export function fakeVariables(options: { failSave?: boolean } = {}) {
  const { kept, commands, run, read } = fakeKeychain(options);
  return { variables: new VariableSecrets({ available: true, run, read }), kept, commands };
}
