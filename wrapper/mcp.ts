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
import { saidInstead } from './answers.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { type ControlSetup, registerControlTools } from './control/tools.ts';
import { type Conversations, saidInToolCall } from './conversations.ts';
import { type DebugSettings, registerDebugTools } from './debug.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import type { McpSecrets } from './mcp-secrets.ts';
import { serverInstructions } from './server-instructions.ts';
import { EvalFolder, registerTranscriptionTool } from './transcription-eval.ts';
import type { VariableSecrets } from './variables.ts';
import { registerVisualTools, windowFor } from './visual-tools.ts';
import type { VisualBridge } from './visuals.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';

/** Opens the settings window (app/Settings.tsx) on the owner's Mac. */
export const SETTINGS_TOOL = 'settings_open';

/** Starts the conversation over once the reply ends (Conversations.clearAfterTurn). */
export const CLEAR_TOOL = 'conversation_clear';

/** Mutes the owner's microphone once the reply has been read aloud (the panel's mute, app/mute-after.ts). */
export const MUTE_TOOL = 'microphone_mute';

/** Answers the user's words with a reaction on them instead of words, so nothing is read aloud. */
export const REACT_TOOL = 'conversation_react';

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
  { conversations, visuals, vocabulary, extensions, skillsFolder, mcpSecrets, variables, control, debug }: McpDeps,
  conversationId: string,
): McpServer {
  const debugOn = debug?.settings.on() === true;
  const server = new McpServer(
    { name: 'jarvis', version: '0.2.0' },
    { instructions: serverInstructions(control, debugOn ? { repo: debug.settings.repo() } : undefined) },
  );
  carrySaidWords(server);

  server.registerTool(
    SHOW_UI_TOOL,
    {
      title: 'Add UI pieces to the reply',
      description:
        "Adds UI pieces to the reply. choices are buttons that send their text as the user's reply when pressed, meter is an amount within a range, and list is a list of items. They show in a window of their own (see window). The screen draws the pieces, so don't repeat their contents in your text. Write your one sentence about them before calling this tool, not after: it is read aloud while the window fills. When the user is talking by voice only, the pieces only appear on screen, so say what matters in words too.",
      // The blocks' shape (src/ui/blocks.ts): the MCP SDK checks the call against it before it gets here.
      inputSchema: showUiInputSchema.shape,
    },
    async ({ blocks, window: named }) => {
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
      description:
        "Opens Jarvis's settings window on the user's Mac. It lists the MCP servers, plugins and skills the user added to Jarvis and which tools ask each time, and there the user can add, remove, let tools run without asking or make them ask again. Use it when the user asks to see their MCP or to open the settings (not Claude Code's /mcp or claude.ai's connectors).",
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
      description:
        'Clears this conversation once your reply ends: the talk so far is let go, and the next message starts a fresh session with none of it. The windows open stay. Use it only when the user asks to start over, clear the conversation or begin a new one. Say in a few words that it will start afresh, and do nothing else after calling it.',
      inputSchema: {},
    },
    async () => {
      await conversations.clearAfterTurn(conversationId);
      return { content: [{ type: 'text' as const, text: 'The conversation clears when this reply ends.' }] };
    },
  );

  server.registerTool(
    MUTE_TOOL,
    {
      title: "Mute the user's microphone",
      description:
        "Mutes the user's microphone once your reply has been read aloud, the same as the microphone button in the notch: from then on Jarvis hears nothing until the user unmutes it with that button. Use it when the user asks you to mute, to stop listening or not to listen for a while. You cannot unmute it: while it is muted, nothing the user says reaches you. Say in a few words that you will mute and that the microphone button turns it back on, and do nothing else after calling it.",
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
      description:
        'Puts a reaction (one emoji) on the user\'s last words instead of answering in words: the screen shows it on their words with a short sound, and nothing is read aloud. Use it when their words need no answer: an acknowledgement, a thanks, an okay that closes the exchange ("ok", "got it", "thanks"). After calling it, write no text at all, so Jarvis stays quiet. When their words approve a step, answer your question or let work go on ("ok, go ahead"), do that work instead; a reaction never replaces it. Don\'t use it for a question or a request.',
      inputSchema: {
        emoji: z
          .string()
          .optional()
          .describe(`One emoji, such as 👍 for an okay or 🙏 for a thanks. ${DEFAULT_REACTION} when left out.`),
      },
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
            text: reacted
              ? 'Reacted. Write nothing more, so nothing is read aloud.'
              : 'There are no words of the user to react to now.',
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

type ToolResult = { content?: { type: string; text?: string }[] };

/**
 * When a tool asked the person and they said something that picked no option, the question closed and their words
 * go back with the tool's result, so the turn goes on and the model answers them (Conversations.askFromTool).
 */
function carrySaidWords(server: McpServer): void {
  const register = server.registerTool.bind(server) as (
    name: string,
    config: unknown,
    handler: (...args: unknown[]) => Promise<ToolResult>,
  ) => unknown;
  (server as unknown as { registerTool: typeof register }).registerTool = (name, config, handler) =>
    register(name, config, async (...args) => {
      const said: string[] = [];
      const result = await saidInToolCall.run(said, () => handler(...args));
      if (said.length === 0) return result;
      const words = said.map((text) => ({ type: 'text' as const, text: saidInstead(text) }));
      return { ...result, content: [...(result.content ?? []), ...words] };
    });
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
