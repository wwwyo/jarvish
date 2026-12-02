// The wrapper's own MCP server, given to every harness: tools that tell the clients what to draw (show_ui),
// the visuals on the panel (visual-tools.ts), the words speech recognition should hear right (vocabulary.ts),
// the MCP servers, plugins and skills the owner adds (extensions.ts) and the window that shows them, and, when the wrapper runs them, the tools for the owner's Mac
// (control/tools.ts). The token in the request says which
// conversation the call belongs to, so a harness never passes conversation ids around.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { toJsonSchema } from '@valibot/to-json-schema';
import * as v from 'valibot';
import { z } from 'zod';
import { SHOW_UI_TOOL, showUiInputSchema } from '../src/ui/blocks.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { type ControlSetup, registerControlTools } from './control/tools.ts';
import type { Conversations } from './conversations.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import { serverInstructions } from './server-instructions.ts';
import { registerVisualTools } from './visual-tools.ts';
import type { VisualBridge } from './visuals.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';

// The blocks' shape is written once, in valibot (src/ui/blocks.ts). The MCP SDK wants zod, so the JSON schema
// derived from it is turned back into zod for the tool listing; the call itself is checked with valibot.
/** Opens the settings window (app/Settings.tsx) on the owner's Mac. */
export const SETTINGS_TOOL = 'settings_open';

const showUiShape = (z.fromJSONSchema(toJsonSchema(showUiInputSchema) as never) as z.ZodObject).shape;

/** Stateless Streamable HTTP, one server per POST, like the settings server it replaces. */
export interface McpDeps {
  conversations: Conversations;
  visuals: VisualBridge;
  vocabulary: VocabularyStore;
  extensions: ExtensionsStore;
  skillsFolder?: string;
  control?: ControlSetup;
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
  { conversations, visuals, vocabulary, extensions, skillsFolder, control }: McpDeps,
  conversationId: string,
): McpServer {
  const server = new McpServer({ name: 'jarvis', version: '0.2.0' }, { instructions: serverInstructions(control) });

  server.registerTool(
    SHOW_UI_TOOL,
    {
      title: 'Add UI pieces to the reply',
      description:
        "Adds UI pieces to the reply. choices are buttons that send their text as the user's reply when pressed, meter is an amount within a range, and list is a list of items. The screen draws the pieces, so don't repeat their contents in your text. When the user is talking by voice only, the pieces only appear on screen, so say what matters in words too.",
      inputSchema: showUiShape,
    },
    async (input) => {
      const parsed = v.safeParse(showUiInputSchema, input);
      if (!parsed.success) return invalid(parsed.issues);
      await conversations.emitFromTool(conversationId, (turnId) => ({
        type: 'ui',
        turnId,
        blocks: parsed.output.blocks,
      }));
      return { content: [{ type: 'text' as const, text: 'shown' }] };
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

  registerVocabularyTools(server, vocabulary);
  registerExtensionTools(server, {
    store: extensions,
    ask: (request) => conversations.askFromTool(conversationId, request),
    words: () => conversations.words(),
    skillsFolder,
  });

  if (control) {
    registerControlTools(server, {
      ...control,
      ask: (request) => conversations.askFromTool(conversationId, request),
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
      words: () => conversations.words(),
    });
  }

  return server;
}

function invalid(issues: readonly v.BaseIssue<unknown>[]) {
  const lines = issues.map((issue) => `${v.getDotPath(issue) ?? '(root)'}: ${issue.message}`);
  return { isError: true, content: [{ type: 'text' as const, text: lines.join('\n') }] };
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
