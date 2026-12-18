import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { PromptImage } from '@navie/shared/images.ts';
import type { Language } from '@navie/shared/language.ts';

import type { Always } from '../always.ts';
import { type AppOptions, createApp } from '../app.ts';
import { AssistantNames } from '../assistant.ts';
import { Control, type Role, ROLES } from '../control/control.ts';
import type { Driver, DriverAnswer, DriverTool } from '../control/cua.ts';
import { DEFAULT_POLICY } from '../control/policy.ts';
import type { ControlSetup } from '../control/tools.ts';
import { Conversations } from '../conversations.ts';
import type { NavieEvent } from '../events.ts';
import type { FinishForm } from '../forms.ts';
import { Frames } from '../frames.ts';
import type { Harness, HarnessContext, HarnessSession } from '../harness.ts';
import { McpOAuth, OAuthKeychain } from '../mcp-oauth.ts';
import { navieRules } from '../mcp.ts';
import type { MemorySetup } from '../memory/routes.ts';
import type { OwnerServers } from '../owner-servers.ts';
import { SecretsKeychain } from '../secrets.ts';
import { Selections } from '../selection.ts';
import type { SetupRouteOptions } from '../setup.ts';
import { Store } from '../store.ts';
import { ToolPermissions } from '../tool-permissions.ts';
import { wordsFor } from '../words/index.ts';
import { Works } from '../work.ts';

export const CUA_TOOLS: DriverTool[] = JSON.parse(
  readFileSync(join(import.meta.dirname, 'control', 'cua-tools.json'), 'utf8'),
) as DriverTool[];

export interface FakeDriver extends Driver {
  calls: { name: string; args: Record<string, unknown> }[];
}

export function fakeDriver(
  options: {
    accessibility?: boolean;
    broken?: string;
    answer?: (name: string, args: Record<string, unknown>) => DriverAnswer | undefined;
  } = {},
): FakeDriver {
  const calls: FakeDriver['calls'] = [];
  return {
    calls,
    tools: async () => (options.broken ? { ok: false, message: options.broken } : { ok: true, tools: CUA_TOOLS }),
    call: async (name, args) => {
      calls.push({ name, args });
      if (options.broken) return { ok: false, message: options.broken };
      if (name === 'check_permissions') {
        const accessibility = options.accessibility ?? true;
        return {
          ok: true,
          content: [{ type: 'text', text: `accessibility: ${accessibility}` }],
          structured: { accessibility, screen_recording: true },
          isError: false,
        };
      }
      return (
        options.answer?.(name, args) ?? {
          ok: true,
          content: [{ type: 'text', text: `${name} done` }],
          structured: name === 'list_windows' ? { windows: [] } : null,
          isError: false,
        }
      );
    },
    close: async () => {},
  };
}

export const PORT = 8790;
export const HOST = `127.0.0.1:${PORT}`;
export const CLIENT_TOKEN = 'client-token-for-tests';

export class FakeHarness implements Harness {
  readonly name = 'fake';
  contexts: HarnessContext[] = [];
  sent: string[] = [];
  added: string[] = [];
  images: (readonly PromptImage[])[] = [];
  aborted = 0;
  compacted = 0;
  compacts = true;
  canAdd = true;
  onSend: ((context: HarnessContext, turnId: string, text: string) => void) | null = null;
  onAdd: ((context: HarnessContext, turnId: string, text: string) => void) | null = null;
  startFails: ((context: HarnessContext) => boolean) | null = null;

  async start(context: HarnessContext): Promise<HarnessSession> {
    if (this.startFails?.(context)) throw new Error('could not start');
    this.contexts.push(context);
    return {
      resumeId: `fake-${context.conversationId}`,
      send: async (turnId, text, images = []) => {
        this.sent.push(text);
        this.images.push(images);
        if (this.onSend) return this.onSend(context, turnId, text);
        context.emit({ type: 'text-delta', turnId, text: `echo: ${text}` });
        context.emit({ type: 'turn-end', turnId, reason: 'completed' });
      },
      add: async (turnId, text, images = []) => {
        if (!this.canAdd) return false;
        this.added.push(text);
        this.images.push(images);
        this.onAdd?.(context, turnId, text);
        return true;
      },
      abort: async () => {
        this.aborted++;
      },
      compact: async () => {
        this.compacted++;
        return this.compacts;
      },
      close: async () => {},
    };
  }
}

export interface Setup {
  app: ReturnType<typeof createApp>;
  conversations: Conversations;
  frames: Frames;
  selections: Selections;
  store: Store;
  dir: string;
  works: Works | null;
  navieControl: Control;
  cleanup(): Promise<void>;
}

export function worksFor(conversations: Conversations, store: Store): Works {
  return new Works({ host: conversations, events: () => store.workEvents() });
}

export function setup(
  harness: Harness,
  options: {
    actionTimeoutMs?: number;
    control?: ControlSetup;
    language?: Language | null;
    signIn?: AppOptions['signIn'];
    always?: (dir: string, store: Store) => Always;
    memory?: (dir: string, store: Store) => MemorySetup;
    setup?: (dir: string, store: Store) => SetupRouteOptions;
    inspect?: AppOptions['inspect'];
    pluginServers?: (dir: string, store: Store) => AppOptions['pluginServers'];
    debug?: (dir: string, store: Store, conversations: Conversations) => AppOptions['debug'];
    secrets?: SecretsKeychain;
    now?: () => number;
    works?: boolean;
    finishForm?: FinishForm;
    oauth?: (store: Store) => McpOAuth;
    owners?: OwnerServers;
  } = {},
): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'navie-server-'));
  const store = new Store(join(dir, 'jarvis.sqlite'));
  const language = options.language === undefined ? 'ja' : options.language;
  if (language) store.setLanguage(language);
  const frames = new Frames(store);
  const conversations: Conversations = new Conversations({
    store,
    harness,
    mcpUrl: `http://${HOST}/mcp`,
    actionTimeoutMs: options.actionTimeoutMs ?? 5_000,
    now: options.now,
    finishForm: options.finishForm,
  });
  const always = options.always?.(dir, store);
  const selections = new Selections(conversations);
  const works = options.works ? worksFor(conversations, store) : null;
  const navieControl = new Control({
    policy: options.control?.policy ?? DEFAULT_POLICY,
    permissions: new ToolPermissions({ extensions: store }),
    rules: navieRules({
      conversations,
      ...(options.control ? { control: options.control } : {}),
    }),
  });
  const app = createApp({
    passes: navieControl,
    conversations,
    frames,
    selections,
    ...(works ? { works } : {}),
    always,
    clientToken: CLIENT_TOKEN,
    port: PORT,
    vocabulary: store,
    language: store,
    extensions: store,
    oauth: options.oauth?.(store) ?? noOAuth(store),
    assistant: new AssistantNames(store),
    allowedOrigins: [`http://${HOST}`],
    control: options.control,
    signIn: options.signIn,
    ...(options.inspect ? { inspect: options.inspect } : {}),
    ...(options.pluginServers ? { pluginServers: options.pluginServers(dir, store) } : {}),
    ...(options.setup ? { setup: options.setup(dir, store) } : {}),
    ...(options.memory ? { memory: options.memory(dir, store) } : {}),
    ...(options.debug ? { debug: options.debug(dir, store, conversations) } : {}),
    secrets: options.secrets ?? new SecretsKeychain({ available: false }),
  });
  return {
    app,
    conversations,
    frames,
    selections,
    store,
    dir,
    works,
    navieControl,
    cleanup: async () => {
      works?.close();
      await options.owners?.close();
      await conversations.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function noOAuth(store: Store): McpOAuth {
  return new McpOAuth({
    store,
    keychain: new OAuthKeychain({ available: false }),
    fetch: async () => new Response(null, { status: 404 }),
    open: async () => false,
    words: () => wordsFor(store.language()),
  });
}

export function clientHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { host: HOST, authorization: `Bearer ${CLIENT_TOKEN}`, 'content-type': 'application/json', ...extra };
}

export function eventsOf(store: Store, conversationId: string): NavieEvent[] {
  return store.events(conversationId, 0).map(({ seq: _seq, at: _at, ...event }) => event as NavieEvent);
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

export function fakeKeychain(options: { failSave?: boolean } = {}) {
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
  return { secrets: new SecretsKeychain({ available: true, run, read }), kept, commands };
}

export interface ToolAnswer {
  content: unknown[];
  isError?: boolean;
}

export interface RoleClients {
  listTools(): Promise<{ tools: Awaited<ReturnType<Client['listTools']>>['tools'] }>;
  callTool(call: { name: string; arguments?: Record<string, unknown> }): ReturnType<Client['callTool']>;
  roleOf(name: string): Promise<Role>;
  instructions(): string;
  close(): Promise<void>;
}

export async function connectRoles(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  token: string,
): Promise<RoleClients> {
  const clients = new Map<Role, Client>();
  for (const role of ROLES) {
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp/${role}`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
        fetch: async (input, init) => {
          const request = new Request(input, init);
          request.headers.set('host', HOST);
          return await app.fetch(request);
        },
      }),
    );
    clients.set(role, client);
  }
  type Tools = Awaited<ReturnType<Client['listTools']>>['tools'];
  const toolsOf = async (client: Client): Promise<Tools> =>
    client.getServerCapabilities()?.tools ? (await client.listTools()).tools : [];
  const macLast = [...clients].sort(([a], [b]) => Number(a === 'mac') - Number(b === 'mac'));
  const listed = async () => {
    const all: { role: Role; tools: Tools }[] = [];
    for (const [role, client] of clients) all.push({ role, tools: await toolsOf(client) });
    return all;
  };
  const roleOf = async (name: string): Promise<Role> => {
    for (const [role, client] of macLast) {
      if ((await toolsOf(client)).some((tool) => tool.name === name)) return role;
    }
    return 'conversation';
  };
  return {
    listTools: async () => ({ tools: (await listed()).flatMap((each) => each.tools) }),
    callTool: async (call) => {
      const client = clients.get(await roleOf(call.name));
      if (!client) throw new Error(`no server for ${call.name}`);
      return await client.callTool(call);
    },
    roleOf,
    instructions: () =>
      [...clients.values()]
        .map((client) => client.getInstructions() ?? '')
        .filter(Boolean)
        .join('\n\n'),
    close: async () => {
      for (const client of clients.values()) await client.close();
    },
  };
}

export function throughControl(client: RoleClients, navieControl: Control, context: HarnessContext) {
  return {
    async callTool(call: { name: string; arguments?: Record<string, unknown> }): Promise<ToolAnswer> {
      const input = call.arguments ?? {};
      const role = await client.roleOf(call.name);
      const verdict = await navieControl.decide(context.mcp.token, `mcp__${role}__${call.name}`, input, {
        action: (request) => context.action(request),
        words: () => wordsFor(context.language()),
      });
      if (!verdict.allowed) return { content: [{ type: 'text', text: verdict.reason }], isError: true };
      return (await client.callTool({ name: call.name, arguments: input })) as ToolAnswer;
    },
  };
}
