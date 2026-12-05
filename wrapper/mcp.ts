// The wrapper's own MCP server, given to every harness: tools that tell the clients what to draw (show_ui),
// the visuals on the panel (visual-tools.ts), the words speech recognition should hear right (vocabulary.ts),
// the MCP servers, plugins and skills the owner adds (extensions.ts) and the window that shows them, starting the
// conversation over (conversation_clear), muting the microphone (microphone_mute), answering with a reaction instead of words (conversation_react), and, when the wrapper runs them, the tools for the owner's Mac
// (control/tools.ts). The token in the request says which
// conversation the call belongs to, so a harness never passes conversation ids around.
import { randomBytes } from 'node:crypto';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';

import { SHOW_UI_TOOL, showUiInputSchema } from '../src/ui/blocks.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { type ControlSetup, registerControlTools } from './control/tools.ts';
import type { Conversations } from './conversations.ts';
import { type DebugSettings, registerDebugTools } from './debug.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import type { LanguageStore } from './language.ts';
import type { McpSecrets } from './mcp-secrets.ts';
import { serverInstructions } from './server-instructions.ts';
import { registerSetupTools } from './setup-tools.ts';
import type { SetupRouteOptions } from './setup.ts';
import { EvalFolder, registerTranscriptionTool } from './transcription-eval.ts';
import type { VariableSecrets } from './variables.ts';
import { registerVisualTools, sayFirst, windowFor } from './visual-tools.ts';
import type { VisualBridge } from './visuals.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';
import type { VoiceBridge } from './voice-calls.ts';

/** Opens the settings window (app/Settings.tsx) on the owner's Mac. */
export const SETTINGS_TOOL = 'settings_open';

/** Starts the conversation over once the reply ends (Conversations.clearAfterTurn). */
export const CLEAR_TOOL = 'conversation_clear';

/** Mutes the owner's microphone once the reply has been read aloud (the panel's mute, app/mute-after.ts). */
export const MUTE_TOOL = 'microphone_mute';

/** Answers the user's words with a reaction on them instead of words, so nothing is read aloud. */
export const REACT_TOOL = 'conversation_react';

/** What conversation_react answers: the words after it are let go (Conversations), so the turn can end. */
export const REACTED = 'Reacted. Words written after this are not shown or read aloud.';

/** The reaction when the model names none. */
export const DEFAULT_REACTION = '👍';

/** One emoji: a single grapheme drawn as a picture. */
export function isEmoji(text: string): boolean {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
  return graphemes.length === 1 && /\p{Extended_Pictographic}/u.test(text);
}

/** Stateless Streamable HTTP, one server per POST, like the settings server it replaces. */
export interface McpDeps {
  conversations: Conversations;
  visuals: VisualBridge;
  vocabulary: VocabularyStore;
  extensions: ExtensionsStore;
  skillsFolder?: string;
  /** Where the header values the owner typed for a server are kept (mcp-secrets.ts); tests pass their own. */
  mcpSecrets?: McpSecrets;
  /** Where the variables' values are kept (variables.ts); tests pass their own. */
  variables?: VariableSecrets | undefined;
  control?: ControlSetup;
  /** Debug mode (debug.ts): its tools are offered only while it is on. */
  debug?: { settings: DebugSettings; dataDir: string };
  language?: LanguageStore;
  voice?: VoiceBridge;
  setup?: SetupRouteOptions;
}

export async function handleMcp(request: Request, deps: McpDeps): Promise<Response> {
  const { conversations } = deps;
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const token = bearer(request);
  const conversationId = token ? conversations.conversationForMcpToken(token) : null;
  if (!conversationId) return new Response('unauthorized', { status: 401 });

  const server = buildServer(deps, conversationId);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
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
  }: McpDeps,
  conversationId: string,
): McpServer {
  const debugOn = debug?.settings.on() === true;
  const server = new McpServer(
    { name: 'jarvis', version: '0.2.0' },
    { instructions: serverInstructions(control, debugOn ? { repo: debug.settings.repo() } : undefined) },
  );

  server.registerTool(
    SHOW_UI_TOOL,
    {
      title: 'Add UI pieces to the reply',
      description: 'Adds UI pieces (choices, meter, list) to the reply.',
      // The blocks' shape (src/ui/blocks.ts): the MCP SDK checks the call against it before it gets here.
      inputSchema: showUiInputSchema.shape,
    },
    async ({ blocks, window: named }) => {
      if (!(await conversations.saidInTurn(conversationId))) return sayFirst();
      let window = '';
      await conversations.emitFromTool(conversationId, (turnId) => {
        window = windowFor(conversations, conversationId, turnId, named, `u-${randomBytes(4).toString('hex')}`);
        return { type: 'ui', turnId, blocks, window };
      });
      return { content: [{ type: 'text' as const, text: `Shown in the window "${window}".` }] };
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
          { type: 'text' as const, text: 'The conversation clears when this reply ends. The open windows stay.' },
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

  registerVocabularyTools(server, vocabulary);
  registerExtensionTools(server, {
    store: extensions,
    ask: (request) => conversations.askFromTool(conversationId, request),
    askForm: (request) => conversations.askFormFromTool(conversationId, request),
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
      ask: (request) => conversations.askFromTool(conversationId, request),
      askForm: (request) => conversations.askFormFromTool(conversationId, request),
      words: () => conversations.words(),
    });
  }

  if (control) {
    registerControlTools(server, {
      ...control,
      ask: (request) => conversations.askFromTool(conversationId, request),
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
      words: () => conversations.words(),
    });
  }

  if (debug && debugOn) {
    registerDebugTools(server, {
      settings: debug.settings,
      dataDir: debug.dataDir,
      conversationId,
      ask: (request) => conversations.askFromTool(conversationId, request),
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
