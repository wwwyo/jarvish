import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';

import type { Always } from './always.ts';
import type { AppBridge } from './app-calls.ts';
import type { AssistantNames } from './assistant.ts';
import type { DriverTools } from './control/cua.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { type ControlSetup, DRIVER_PREFIX, registerControlTools } from './control/tools.ts';
import type { CompactRequest, Conversations } from './conversations.ts';
import { type DebugSettings, registerDebugTools, type RestartPlace } from './debug.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import type { Fields } from './field.ts';
import { registerFrameTools } from './frame-tools.ts';
import type { FrameBridge } from './frames.ts';
import { type Inbox, registerInboxTools } from './inbox.ts';
import type { LanguageStore } from './language.ts';
import type { LegacyHeaderSecrets } from './legacy-header-secrets.ts';
import type { McpOAuth } from './mcp-oauth.ts';
import type { MemorySetup } from './memory/routes.ts';
import { registerMemoryTools } from './memory/tools.ts';
import { registerScheduleTools, type Schedules } from './schedules.ts';
import type { SecretsKeychain } from './secrets.ts';
import { serverInstructions, workServerInstructions } from './server-instructions.ts';
import { ledger } from './setting-ledger.ts';
import type { PluginServerRoutes } from './settings.ts';
import { registerSetupTools } from './setup-tools.ts';
import type { SetupRouteOptions } from './setup.ts';
import type { Spaces } from './spaces.ts';
import { EvalFolder, registerTranscriptionTool } from './transcription-eval.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';
import { registerWorkTools } from './work-tools.ts';
import type { Works } from './work.ts';

export const SETTINGS_TOOL = 'settings_open';

export const CLEAR_TOOL = 'conversation_clear';

export const COMPACT_TOOL = 'conversation_compact';

const COMPACT_ANSWERS: Record<CompactRequest, string> = {
  'after-reply':
    'The conversation is compacted into a summary when this reply ends; it goes on from there. The open spaces stay.',
  'not-asked': 'Not compacted: only a turn in which the user spoke can compact the conversation.',
  clearing: 'Not compacted: the conversation clears when this reply ends.',
};

export const MUTE_TOOL = 'microphone_mute';

export const REACT_TOOL = 'conversation_react';

export const REACTED = 'Reacted. Words written after this are not shown.';

export const DEFAULT_REACTION = '👍';

export function isEmoji(text: string): boolean {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
  return graphemes.length === 1 && /\p{Extended_Pictographic}/u.test(text);
}

export interface McpDeps {
  conversations: Conversations;
  spaces: Spaces;
  frames: FrameBridge;
  appCalls?: AppBridge;
  fields?: Fields;
  vocabulary: VocabularyStore;
  extensions: ExtensionsStore;
  oauth: McpOAuth;
  skillsFolder?: string;
  legacyHeaderSecrets?: LegacyHeaderSecrets;
  secrets?: SecretsKeychain | undefined;
  control?: ControlSetup;
  debug?: RestartPlace & { settings: DebugSettings };
  language?: LanguageStore;
  assistant?: AssistantNames;
  always?: Always;
  pluginServers?: PluginServerRoutes;
  setup?: SetupRouteOptions;
  works?: Works;
  memory?: MemorySetup;
  inbox?: Inbox;
  schedules?: Schedules;
}

const NO_DRIVER: DriverTools = { ok: false, message: 'no driver' };
const NOT_NEEDED: DriverTools = { ok: false, message: 'not listed for this request' };

export async function handleMcp(request: Request, deps: McpDeps): Promise<Response> {
  const { conversations } = deps;
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const token = bearer(request);
  const conversationId = token ? conversations.conversationForMcpToken(token) : null;
  const work = token && !conversationId ? conversations.workForMcpToken(token) : null;
  if (!conversationId && !work) return new Response('unauthorized', { status: 401 });

  const driverTools = !deps.control
    ? NO_DRIVER
    : (await needsDriverTools(request))
      ? await deps.control.driver.tools()
      : NOT_NEEDED;
  const server = work
    ? buildWorkServer(deps, work, driverTools)
    : buildServer(deps, conversationId as string, driverTools);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

async function needsDriverTools(request: Request): Promise<boolean> {
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  return (Array.isArray(body) ? body : [body]).some((message) => {
    if (!message || typeof message !== 'object') return false;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    if (method === 'tools/list') return true;
    return method === 'tools/call' && typeof params?.name === 'string' && params.name.startsWith(DRIVER_PREFIX);
  });
}

function buildWorkServer(
  { conversations, control, setup }: McpDeps,
  { conversationId, workId }: { conversationId: string; workId: string },
  driverTools: DriverTools,
): McpServer {
  const instructions = workServerInstructions(control !== undefined, setup?.harness === 'claude-code');
  const server = new McpServer({ name: 'jarvis', version: '0.2.0' }, instructions ? { instructions } : {});
  if (control) {
    registerControlTools(server, {
      ...control,
      driverTools,
      action: async (request) => (await conversations.actionForWork(conversationId, workId, request)).choice,
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
      words: () => conversations.words(),
    });
  }
  return server;
}

function buildServer(
  {
    conversations,
    spaces,
    frames,
    appCalls,
    fields,
    vocabulary,
    extensions,
    oauth,
    skillsFolder,
    legacyHeaderSecrets,
    secrets,
    control,
    debug,
    language,
    assistant,
    always,
    pluginServers,
    setup,
    works,
    memory,
    inbox,
    schedules,
  }: McpDeps,
  conversationId: string,
  driverTools: DriverTools,
): McpServer {
  const debugOn = debug?.settings.on() === true;
  const server = new McpServer(
    { name: 'jarvis', version: '0.2.0' },
    {
      instructions: serverInstructions(
        control !== undefined,
        debugOn ? { repo: debug.settings.repo() } : undefined,
        memory !== undefined,
      ),
    },
  );

  registerFrameTools(server, {
    conversations,
    spaces,
    frames,
    conversationId,
    policy: control?.policy ?? DEFAULT_POLICY,
  });

  server.registerTool(
    SETTINGS_TOOL,
    {
      title: "Open Jarvis's settings window",
      description: "Opens Jarvis's settings window.",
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
        content: [
          { type: 'text' as const, text: 'The conversation clears when this reply ends. The open spaces stay.' },
        ],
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
                ? 'The microphone mutes once this reply ends. Only the user can unmute it, with the microphone button.'
                : 'Could not mute: no screen is connected.',
          },
        ],
        ...(listening > 0 ? {} : { isError: true }),
      };
    },
  );

  server.registerTool(
    REACT_TOOL,
    {
      title: "React to the user's words without replying",
      description: "Answers the user's last words with one emoji instead of words.",
      inputSchema: { emoji: z.string().optional() },
    },
    async ({ emoji }) => {
      const reaction = emoji?.trim() || DEFAULT_REACTION;
      if (!isEmoji(reaction)) {
        return {
          content: [{ type: 'text' as const, text: 'Give one emoji, such as 👍.' }],
          isError: true,
        };
      }
      const reacted = await conversations.react(conversationId, reaction);
      return {
        content: [
          {
            type: 'text' as const,
            text: reacted ? REACTED : 'There are no words of the user to react to now.',
          },
        ],
        ...(reacted ? {} : { isError: true }),
      };
    },
  );

  if (works) registerWorkTools(server, { works, conversationId });
  if (inbox) {
    registerInboxTools(server, {
      inbox,
      turn: () => conversations.turnNow(conversationId),
      userTurn: () => conversations.userTurn(conversationId),
    });
  }
  if (schedules) registerScheduleTools(server, schedules);

  if (memory) registerMemoryTools(server, memory.memory, memory.dreamer, conversationId);
  registerVocabularyTools(server, vocabulary);
  registerExtensionTools(server, {
    store: extensions,
    action: (request) => conversations.actionFromTool(conversationId, request),
    actionForm: (request, after) => conversations.actionFormFromTool(conversationId, request, after),
    words: () => conversations.words(),
    skillsFolder,
    ...(legacyHeaderSecrets ? { legacy: legacyHeaderSecrets } : {}),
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

  if (control) {
    registerControlTools(server, {
      ...control,
      driverTools,
      ...(fields ? { field: fields.for(conversationId) } : {}),
      action: (request) => conversations.actionFromTool(conversationId, request),
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
      words: () => conversations.words(),
      ...(appCalls
        ? {
            look: {
              seen: () => conversations.seenNow(conversationId),
              read: (seen, image) => appCalls.call(conversationId, { method: 'look', seen, image }),
            },
          }
        : {}),
    });
  }

  if (debug && debugOn) {
    registerDebugTools(server, {
      settings: debug.settings,
      dataDir: debug.dataDir,
      platform: debug.platform,
      run: debug.run,
      conversationId,
    });
    registerTranscriptionTool(server, new EvalFolder(debug.dataDir));
  }

  return server;
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
