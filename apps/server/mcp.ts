import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { MICROPHONE_KEY } from '@navie/shared/desktop.ts';

import type { Always } from './always.ts';
import type { AppBridge } from './app-calls.ts';
import type { AssistantNames } from './assistant.ts';
import { type Control, MAC_MCP, type Role, ROLES, type RuleSource } from './control/control.ts';
import type { DriverTools } from './control/cua.ts';
import { controlRule, type ControlSetup, DRIVER_TOOLS, registerControlTools } from './control/tools.ts';
import type { CompactRequest, Conversations } from './conversations.ts';
import { type DebugSettings, registerDebugTools, type RestartPlace } from './debug.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import { registerFrameTools } from './frame-tools.ts';
import type { Frames } from './frames.ts';
import type { LanguageStore } from './language.ts';
import type { McpOAuth } from './mcp-oauth.ts';
import type { MemorySetup } from './memory/routes.ts';
import { registerMemoryTools } from './memory/tools.ts';
import type { SecretsKeychain } from './secrets.ts';
import { roleInstructions } from './server-instructions.ts';
import { ledger } from './setting-ledger.ts';
import type { PluginServerRoutes } from './settings.ts';
import { registerSetupTools } from './setup-tools.ts';
import type { SetupRouteOptions } from './setup.ts';
import { EvalFolder, registerTranscriptionTool } from './transcription-eval.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';
import { registerWorkTools } from './work-tools.ts';
import type { Works } from './work.ts';

export const SETTINGS_TOOL = 'settings_open';

export const CLEAR_TOOL = 'conversation_clear';

export const COMPACT_TOOL = 'conversation_compact';

const COMPACT_ANSWERS: Record<CompactRequest, string> = {
  'after-reply': 'The conversation is compacted into a summary when this reply ends; it goes on from there.',
  'not-asked': 'Not compacted: only a turn in which the user spoke can compact the conversation.',
  clearing: 'Not compacted: the conversation clears when this reply ends.',
};

export const MUTE_TOOL = 'microphone_mute';

export interface McpDeps {
  conversations: Conversations;
  frames: Frames;
  appCalls?: AppBridge;
  vocabulary: VocabularyStore;
  extensions: ExtensionsStore;
  oauth: McpOAuth;
  skillsFolder?: string;
  secrets?: SecretsKeychain | undefined;
  control?: ControlSetup;
  passes?: Passes;
  debug?: RestartPlace & { settings: DebugSettings };
  language?: LanguageStore;
  assistant?: AssistantNames;
  always?: Always;
  pluginServers?: PluginServerRoutes;
  setup?: SetupRouteOptions;
  works?: Works;
  memory?: MemorySetup;
}

export type Passes = Pick<Control, 'passed'>;

const NO_DRIVER: DriverTools = { ok: false, message: 'no driver' };
const NOT_NEEDED: DriverTools = { ok: false, message: 'not listed for this request' };

export async function handleMcp(request: Request, role: string, deps: McpDeps): Promise<Response> {
  const { conversations } = deps;
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const token = bearer(request);
  const conversationId = token ? conversations.conversationForMcpToken(token) : null;
  if (!token || !conversationId) return new Response('unauthorized', { status: 401 });
  const own = ROLES.find((each) => each === role);
  if (!own) return new Response('no such MCP server', { status: 404 });

  const driverTools =
    own !== MAC_MCP || !deps.control
      ? NO_DRIVER
      : (await needsDriver(request))
        ? await deps.control.driver.tools()
        : NOT_NEEDED;
  const passed = (tool: string, input: Record<string, unknown>) =>
    deps.passes?.passed(token, `mcp__${own}__${tool}`, input) ?? false;
  const server = buildServer(own, deps, conversationId, driverTools, passed);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

async function needsDriver(request: Request): Promise<boolean> {
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return (Array.isArray(body) ? body : [body]).some((message: unknown) => {
    if (!message || typeof message !== 'object') return false;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    if (method === 'tools/list') return true;
    return method === 'tools/call' && typeof params?.name === 'string' && params.name in DRIVER_TOOLS;
  });
}

type Passed = (tool: string, input: Record<string, unknown>) => boolean;

export interface RuleDeps {
  conversations: Pick<Conversations, 'conversationForMcpToken' | 'words' | 'snapshotNow'>;
  control?: ControlSetup;
}

export function navieRules({ conversations, control }: RuleDeps): RuleSource {
  return async (token, role, tool, input) => {
    const conversationId = conversations.conversationForMcpToken(token);
    if (!conversationId) return { type: 'refuse', message: 'This conversation has ended.' };
    if (role !== MAC_MCP || !control) return { type: 'own' };
    const rule = await controlRule(tool, input, {
      policy: control.policy,
      ownPids: control.ownPids,
      words: () => conversations.words(),
      look: { snapshot: () => conversations.snapshotNow(conversationId) },
    });
    return rule ?? { type: 'own' };
  };
}

type Register = (
  server: McpServer,
  deps: McpDeps,
  conversationId: string,
  driverTools: DriverTools,
  passed: Passed,
) => void;

const ROLE_TOOLS: Record<Role, Register> = {
  conversation: registerConversationTools,
  screen: (server, { conversations, frames }, conversationId) =>
    registerFrameTools(server, { conversations, frames, conversationId }),
  mac: registerMacTools,
  memory: (server, { memory }, conversationId) => {
    if (memory) registerMemoryTools(server, memory.memory, memory.dreamer, conversationId);
  },
  settings: registerSettingsTools,
  debug: (server, { debug }, conversationId) => {
    if (!debug?.settings.on()) return;
    registerDebugTools(server, {
      settings: debug.settings,
      dataDir: debug.dataDir,
      platform: debug.platform,
      run: debug.run,
      conversationId,
    });
    registerTranscriptionTool(server, new EvalFolder(debug.dataDir));
  },
};

function buildServer(
  role: Role,
  deps: McpDeps,
  conversationId: string,
  driverTools: DriverTools,
  passed: Passed,
): McpServer {
  const { debug, control, memory } = deps;
  const instructions = roleInstructions(role, {
    control: control !== undefined,
    memory: memory !== undefined,
    ...(debug?.settings.on() ? { debug: { repo: debug.settings.repo() } } : {}),
  });
  const server = new McpServer({ name: role, version: '0.3.0' }, instructions ? { instructions } : {});
  ROLE_TOOLS[role](server, deps, conversationId, driverTools, passed);
  return server;
}

function registerConversationTools(server: McpServer, { conversations, works }: McpDeps, conversationId: string): void {
  server.registerTool(
    CLEAR_TOOL,
    {
      title: 'Start the conversation over',
      description: 'Starts the conversation over once this reply ends.',
      inputSchema: {},
    },
    async () => {
      await conversations.clearAfterTurn(conversationId);
      return {
        content: [{ type: 'text' as const, text: 'The conversation clears when this reply ends.' }],
      };
    },
  );

  server.registerTool(
    COMPACT_TOOL,
    {
      title: 'Compact the conversation',
      description: 'Compacts the conversation into a summary once this reply ends, and goes on from it.',
      inputSchema: {},
    },
    async () => {
      const request = await conversations.compactAfterTurn(conversationId);
      return {
        content: [
          {
            type: 'text' as const,
            text: COMPACT_ANSWERS[request],
          },
        ],
      };
    },
  );

  server.registerTool(
    MUTE_TOOL,
    {
      title: "Mute the user's microphone",
      description: "Mutes the user's microphone once this reply ends.",
      inputSchema: {},
    },
    async () => {
      const listening = await conversations.muteAfterTurn(conversationId);
      return {
        content: [
          {
            type: 'text' as const,
            text:
              listening > 0
                ? `The microphone mutes once this reply ends. Only the user can unmute it, with the microphone button or ${MICROPHONE_KEY.label}.`
                : 'Could not mute: no screen is connected.',
          },
        ],
        ...(listening > 0 ? {} : { isError: true }),
      };
    },
  );

  if (works) registerWorkTools(server, { works, conversationId });
}

function registerMacTools(
  server: McpServer,
  { conversations, control }: McpDeps,
  conversationId: string,
  driverTools: DriverTools,
  passed: Passed,
): void {
  if (control) {
    registerControlTools(server, {
      ...control,
      driverTools,
      passed,
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
      words: () => conversations.words(),
      look: { snapshot: () => conversations.snapshotNow(conversationId) },
    });
  }
}

function registerSettingsTools(
  server: McpServer,
  {
    conversations,
    appCalls,
    vocabulary,
    extensions,
    oauth,
    skillsFolder,
    secrets,
    debug,
    language,
    assistant,
    always,
    pluginServers,
    setup,
    memory,
  }: McpDeps,
  conversationId: string,
): void {
  server.registerTool(
    SETTINGS_TOOL,
    {
      title: "Open Navie's settings window",
      description: "Opens Navie's settings window.",
      inputSchema: {},
    },
    async () => {
      const listening = conversations.broadcast(conversationId, { type: 'open-settings' });
      return {
        content: [
          {
            type: 'text' as const,
            text:
              listening > 0
                ? 'Opened the settings window.'
                : 'Could not open it: no screen is connected. To show them as text, use extensions_list.',
          },
        ],
      };
    },
  );

  registerVocabularyTools(server, vocabulary);
  registerExtensionTools(server, {
    store: extensions,
    action: (request) => conversations.actionFromTool(conversationId, request),
    actionForm: (request, after) => conversations.actionFormFromTool(conversationId, request, after),
    words: () => conversations.words(),
    skillsFolder,
    ...(secrets ? { secrets } : {}),
    ...(pluginServers ? { pluginServers } : {}),
    oauth,
    conversationId,
  });

  if (language) {
    registerSetupTools(server, {
      settings: ledger({
        language,
        ...(assistant ? { assistant } : {}),
        ...(setup ? { setup } : {}),
        ...(always ? { always } : {}),
        ...(memory ? { memory } : {}),
        ...(debug ? { debug: debug.settings } : {}),
        models: {
          read: () => conversations.models(conversationId),
          setModel: (model) => conversations.setModel(conversationId, model),
          setEffort: (effort) => conversations.setEffort(conversationId, effort),
          offersEffort: conversations.offersEffort(),
        },
      }),
      changed: (key) => conversations.broadcastAll({ type: 'setting', key }),
      ...(appCalls ? { app: (call) => appCalls.call(conversationId, call) } : {}),
      ...(setup ? { setup } : {}),
      action: (request) => conversations.actionFromTool(conversationId, request),
      actionForm: (request, after) => conversations.actionFormFromTool(conversationId, request, after),
      words: () => conversations.words(),
    });
  }
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
