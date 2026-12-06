import { randomBytes } from 'node:crypto';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';

import { SHOW_UI_TOOL, showUiInputSchema, type UiBlock } from '../src/ui/blocks.ts';
import { registerBoardTools } from './board-tools.ts';
import type { BoardLink } from './board.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { type ControlSetup, registerControlTools } from './control/tools.ts';
import type { Conversations } from './conversations.ts';
import { type DebugSettings, registerDebugTools } from './debug.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import type { LanguageStore } from './language.ts';
import type { McpSecrets } from './mcp-secrets.ts';
import type { MemorySetup } from './memory/routes.ts';
import { registerMemoryTools } from './memory/tools.ts';
import { serverInstructions } from './server-instructions.ts';
import { registerSetupTools } from './setup-tools.ts';
import type { SetupRouteOptions } from './setup.ts';
import { EvalFolder, registerTranscriptionTool } from './transcription-eval.ts';
import type { VariableSecrets } from './variables.ts';
import { registerVisualTools, sayFirst, spaceFor } from './visual-tools.ts';
import type { VisualBridge } from './visuals.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';
import type { VoiceBridge } from './voice-calls.ts';
import { registerWorkTools } from './work-tools.ts';
import type { Works } from './work.ts';

export const SETTINGS_TOOL = 'settings_open';

export const CLEAR_TOOL = 'conversation_clear';

export const MUTE_TOOL = 'microphone_mute';

export const REACT_TOOL = 'conversation_react';

export const REACTED = 'Reacted. Words written after this are not shown or read aloud.';

export const DEFAULT_REACTION = '👍';

export function isEmoji(text: string): boolean {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
  return graphemes.length === 1 && /\p{Extended_Pictographic}/u.test(text);
}

export interface McpDeps {
  conversations: Conversations;
  visuals: VisualBridge;
  vocabulary: VocabularyStore;
  extensions: ExtensionsStore;
  skillsFolder?: string;
  mcpSecrets?: McpSecrets;
  variables?: VariableSecrets | undefined;
  control?: ControlSetup;
  debug?: { settings: DebugSettings; dataDir: string };
  language?: LanguageStore;
  voice?: VoiceBridge;
  setup?: SetupRouteOptions;
  works?: Works;
  memory?: MemorySetup;
  board?: BoardLink;
}

export async function handleMcp(request: Request, deps: McpDeps): Promise<Response> {
  const { conversations } = deps;
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const token = bearer(request);
  const conversationId = token ? conversations.conversationForMcpToken(token) : null;
  const work = token && !conversationId ? conversations.workForMcpToken(token) : null;
  if (!conversationId && !work) return new Response('unauthorized', { status: 401 });

  const server = work ? buildWorkServer(deps, work) : buildServer(deps, conversationId as string);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

function buildWorkServer(
  { conversations, control }: McpDeps,
  { conversationId, workId }: { conversationId: string; workId: string },
): McpServer {
  const server = new McpServer(
    { name: 'jarvis', version: '0.2.0' },
    control
      ? { instructions: "Jarvis's tools for the user's Mac and web pages. How to use them: the skill jarvis-mac." }
      : {},
  );
  if (control) {
    registerControlTools(server, {
      ...control,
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
    visuals,
    vocabulary,
    extensions,
    skillsFolder,
    mcpSecrets,
    variables,
    control,
    debug,
    language,
    voice,
    setup,
    works,
    memory,
    board,
  }: McpDeps,
  conversationId: string,
): McpServer {
  const debugOn = debug?.settings.on() === true;
  const server = new McpServer(
    { name: 'jarvis', version: '0.2.0' },
    {
      instructions: serverInstructions(
        control,
        debugOn ? { repo: debug.settings.repo() } : undefined,
        memory !== undefined,
        board?.ready() === true,
      ),
    },
  );

  server.registerTool(
    SHOW_UI_TOOL,
    {
      title: 'Add UI pieces to the reply',
      description: 'Adds UI pieces (choices, meter, list, work progress) to the reply.',
      inputSchema: showUiInputSchema.shape,
    },
    async ({ blocks, space: named }) => {
      const unknown = unknownWork(blocks, (id) => works?.get(conversationId, id) ?? null);
      if (unknown !== null) {
        return { content: [{ type: 'text' as const, text: `There is no work ${unknown}.` }], isError: true };
      }
      if (!(await conversations.saidInTurn(conversationId))) return sayFirst();
      let space = '';
      await conversations.emitFromTool(conversationId, (turnId) => {
        space = spaceFor(conversations, conversationId, turnId, named, `u-${randomBytes(4).toString('hex')}`);
        return { type: 'ui', turnId, blocks, space };
      });
      return { content: [{ type: 'text' as const, text: `Shown in the space "${space}".` }] };
    },
  );

  registerVisualTools(server, {
    conversations,
    visuals,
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
    MUTE_TOOL,
    {
      title: "Mute the user's microphone",
      description: "Mutes the user's microphone once this reply has been read aloud.",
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
                ? 'The microphone mutes once this reply has been read aloud. Only the user can unmute it, with the microphone button.'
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
      title: "React to the user's words without speaking",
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
  if (board?.ready()) {
    registerBoardTools(server, board, {
      action: (request) => conversations.actionFromTool(conversationId, request),
      words: () => conversations.words(),
    });
  }

  if (memory) registerMemoryTools(server, memory.memory, memory.dreamer, conversationId);
  registerVocabularyTools(server, vocabulary);
  registerExtensionTools(server, {
    store: extensions,
    action: (request) => conversations.actionFromTool(conversationId, request),
    actionForm: (request) => conversations.actionFormFromTool(conversationId, request),
    words: () => conversations.words(),
    skillsFolder,
    ...(mcpSecrets ? { secrets: mcpSecrets } : {}),
    ...(variables ? { variables } : {}),
  });

  if (language && voice) {
    registerSetupTools(server, {
      language,
      voice: (call) => voice.call(conversationId, call),
      languageChanged: (picked) => conversations.broadcast(conversationId, { type: 'language', language: picked }),
      ...(setup ? { setup } : {}),
      ...(conversations.offersEffort()
        ? {
            models: {
              read: () => conversations.models(conversationId),
              setEffort: (effort) => conversations.setEffort(conversationId, effort),
            },
          }
        : {}),
      action: (request) => conversations.actionFromTool(conversationId, request),
      actionForm: (request) => conversations.actionFormFromTool(conversationId, request),
      words: () => conversations.words(),
    });
  }

  if (control) {
    registerControlTools(server, {
      ...control,
      action: (request) => conversations.actionFromTool(conversationId, request),
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
      words: () => conversations.words(),
    });
  }

  if (debug && debugOn) {
    registerDebugTools(server, {
      settings: debug.settings,
      dataDir: debug.dataDir,
      conversationId,
      action: (request) => conversations.actionFromTool(conversationId, request),
      words: () => conversations.words(),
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

function unknownWork(blocks: UiBlock[], find: (id: string) => unknown): string | null {
  for (const block of blocks) {
    if (block.type === 'work' && block.id !== undefined && find(block.id) === null) return block.id;
  }
  return null;
}
