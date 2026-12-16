import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { PromptImage } from '../../src/images.ts';
import type { Language } from '../../src/language.ts';
import type { Always } from '../../wrapper/always.ts';
import { type AppOptions, createApp } from '../../wrapper/app.ts';
import { AssistantNames } from '../../wrapper/assistant.ts';
import { Control, type Role, ROLES } from '../../wrapper/control/control.ts';
import type { Driver, DriverAnswer, DriverTool } from '../../wrapper/control/cua.ts';
import { DEFAULT_POLICY } from '../../wrapper/control/policy.ts';
import type { ControlSetup } from '../../wrapper/control/tools.ts';
import { Conversations } from '../../wrapper/conversations.ts';
import type { JarvisEvent } from '../../wrapper/events.ts';
import { Fields } from '../../wrapper/field.ts';
import type { FinishForm } from '../../wrapper/forms.ts';
import type { Harness, HarnessContext, HarnessSession } from '../../wrapper/harness.ts';
import { Inbox } from '../../wrapper/inbox.ts';
import type { AnswerReader } from '../../wrapper/jev.ts';
import { LegacyHeaderSecrets } from '../../wrapper/legacy-header-secrets.ts';
import { McpOAuth, OAuthKeychain } from '../../wrapper/mcp-oauth.ts';
import { jarvisRules } from '../../wrapper/mcp.ts';
import type { MemorySetup } from '../../wrapper/memory/routes.ts';
import type { OwnerServers } from '../../wrapper/owner-servers.ts';
import { SecretsKeychain } from '../../wrapper/secrets.ts';
import type { SetupRouteOptions } from '../../wrapper/setup.ts';
import { Spaces } from '../../wrapper/spaces.ts';
import { Store } from '../../wrapper/store.ts';
import { Traces } from '../../wrapper/telemetry.ts';
import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import type { CommandCheck } from '../../wrapper/voice-commands.ts';
import { wordsFor } from '../../wrapper/words/index.ts';
import { Works } from '../../wrapper/work.ts';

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
  spaces: Spaces;
  fields: Fields;
  store: Store;
  dir: string;
  works: Works | null;
  inbox: Inbox | null;
  jarvisControl: Control;
  cleanup(): Promise<void>;
}

export function worksFor(conversations: Conversations, store: Store): Works {
  return new Works({ host: conversations, events: () => store.workEvents() });
}

export function setup(
  harness: Harness,
  options: {
    actionTimeoutMs?: number;
    readAnswer?: AnswerReader;
    control?: ControlSetup;
    language?: Language | null;
    signIn?: AppOptions['signIn'];
    always?: (dir: string, store: Store) => Always;
    memory?: (dir: string, store: Store) => MemorySetup;
    setup?: (dir: string, store: Store) => SetupRouteOptions;
    inspect?: AppOptions['inspect'];
    pluginServers?: (dir: string, store: Store) => AppOptions['pluginServers'];
    debug?: (dir: string, store: Store, conversations: Conversations) => AppOptions['debug'];
    legacyHeaderSecrets?: LegacyHeaderSecrets;
    secrets?: SecretsKeychain;
    checkCommand?: CommandCheck;
    openCommand?: AppOptions['openCommand'];
    now?: () => number;
    traces?: Traces | null;
    works?: boolean;
    finishForm?: FinishForm;
    inbox?: boolean;
    oauth?: (store: Store) => McpOAuth;
    owners?: OwnerServers;
  } = {},
): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-wrapper-'));
  const store = new Store(join(dir, 'jarvis.sqlite'));
  const language = options.language === undefined ? 'ja' : options.language;
  if (language) store.setLanguage(language);
  const inbox = options.inbox
    ? new Inbox({ store, changed: () => conversations.broadcastAll({ type: 'inbox' }) })
    : null;
  const spaces = new Spaces(store, (change) => conversations.broadcastAll({ type: 'space-changed', ...change }));
  const conversations: Conversations = new Conversations({
    store,
    spaces,
    harness,
    mcpUrl: `http://${HOST}/mcp`,
    actionTimeoutMs: options.actionTimeoutMs ?? 5_000,
    readAnswer: options.readAnswer,
    now: options.now,
    traces: options.traces,
    finishForm: options.finishForm,
    ...(inbox ? { inbox } : {}),
    readsFrames: options.control?.policy.panel !== 'deny',
  });
  const always = options.always?.(dir, store);
  const fields = new Fields(conversations);
  const works = options.works ? worksFor(conversations, store) : null;
  const jarvisControl = new Control({
    policy: options.control?.policy ?? DEFAULT_POLICY,
    permissions: new ToolPermissions({ extensions: store }),
    rules: jarvisRules({
      conversations,
      fields,
      ...(options.control ? { control: options.control } : {}),
    }),
  });
  const app = createApp({
    passes: jarvisControl,
    conversations,
    spaces,
    fields,
    ...(options.checkCommand ? { checkCommand: options.checkCommand } : {}),
    ...(options.openCommand ? { openCommand: options.openCommand } : {}),
    ...(works ? { works } : {}),
    traces: options.traces ?? null,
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
    ...(options.legacyHeaderSecrets ? { legacyHeaderSecrets: options.legacyHeaderSecrets } : {}),
    ...(inbox ? { inbox } : {}),
    secrets: options.secrets ?? new SecretsKeychain({ available: false }),
  });
  return {
    app,
    conversations,
    spaces,
    fields,
    store,
    dir,
    works,
    inbox,
    jarvisControl,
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

export function fakeLegacyHeaderSecrets(options: { failSave?: boolean } = {}) {
  const { kept, commands, run, read } = fakeKeychain(options);
  return { legacy: new LegacyHeaderSecrets({ available: true, run, read }), kept, commands };
}

export function fakeSecrets(options: { failSave?: boolean } = {}) {
  const { kept, commands, run, read } = fakeKeychain(options);
  return { secrets: new SecretsKeychain({ available: true, run, read }), kept, commands };
}

export interface CollectedSpan {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  start: number;
  end: number;
  attributes: Record<string, unknown>;
  events: { name: string; at: number }[];
}

interface OtlpValue {
  stringValue?: string;
  intValue?: string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values: OtlpValue[] };
}

function plain(value: OtlpValue): unknown {
  if (value.arrayValue) return value.arrayValue.values.map(plain);
  if (value.intValue !== undefined) return Number(value.intValue);
  return value.stringValue ?? value.doubleValue ?? value.boolValue;
}

function attributesOf(list: { key: string; value: OtlpValue }[]): Record<string, unknown> {
  return Object.fromEntries(list.map(({ key, value }) => [key, plain(value)]));
}

interface OtlpSpan {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: OtlpValue }[];
  events: { name: string; timeUnixNano: string }[];
}

function millis(nanos: string): number {
  return Number(BigInt(nanos) / 1_000_000n);
}

export function collector() {
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const traces = new Traces(
    {
      url: 'http://collector.test/v1/traces',
      headers: { Authorization: 'Basic x' },
      resource: { 'service.name': 'jarvish' },
    },
    {
      post: async (url, init) => {
        sent.push({ url, headers: init.headers, body: init.body });
        return { ok: true, status: 200 };
      },
    },
  );
  const spans = (): CollectedSpan[] =>
    sent.flatMap(({ body }) => {
      const request = JSON.parse(body) as { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
      return request.resourceSpans
        .flatMap((r) => r.scopeSpans.flatMap((scope) => scope.spans))
        .map((span) => ({
          name: span.name,
          traceId: span.traceId,
          spanId: span.spanId,
          ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
          start: millis(span.startTimeUnixNano),
          end: millis(span.endTimeUnixNano),
          attributes: attributesOf(span.attributes),
          events: span.events.map((event) => ({ name: event.name, at: millis(event.timeUnixNano) })),
        }));
    });
  return { traces, sent, spans };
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

export function throughControl(client: RoleClients, jarvisControl: Control, context: HarnessContext) {
  return {
    async callTool(call: { name: string; arguments?: Record<string, unknown> }): Promise<ToolAnswer> {
      const input = call.arguments ?? {};
      const role = await client.roleOf(call.name);
      const verdict = await jarvisControl.decide(context.mcp.token, `mcp__${role}__${call.name}`, input, {
        action: (request) => context.action(request),
        words: () => wordsFor(context.language()),
      });
      if (!verdict.allowed) return { content: [{ type: 'text', text: verdict.reason }], isError: true };
      return (await client.callTool({ name: call.name, arguments: input })) as ToolAnswer;
    },
  };
}
