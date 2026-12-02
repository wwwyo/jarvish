// The wrapper's own MCP server, given to every harness: tools that tell the clients what to draw (show_ui),
// the visuals on the panel (visual-tools.ts), the words speech recognition should hear right (vocabulary.ts),
// the MCP servers, plugins and skills the owner adds (extensions.ts), and, when the wrapper runs them, the tools for the owner's Mac
// (control/tools.ts). The token in the request says which
// conversation the call belongs to, so a harness never passes conversation ids around.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { SHOW_UI_TOOL, showUiInputSchema } from '../src/ui/blocks.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { type ControlSetup, registerControlTools } from './control/tools.ts';
import type { Conversations } from './conversations.ts';
import { type ExtensionsStore, registerExtensionTools } from './extensions.ts';
import { serverInstructions } from './server-instructions.ts';
import { registerVisualTools } from './visual-tools.ts';
import type { VisualBridge } from './visuals.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';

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
      // The blocks' shape (src/ui/blocks.ts): the MCP SDK checks the call against it before it gets here.
      inputSchema: showUiInputSchema.shape,
    },
    async ({ blocks }) => {
      await conversations.emitFromTool(conversationId, (turnId) => ({
        type: 'ui',
        turnId,
        blocks,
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

  registerVocabularyTools(server, vocabulary);
  registerExtensionTools(server, {
    store: extensions,
    ask: (request) => conversations.askFromTool(conversationId, request),
    skillsFolder,
  });

  if (control) {
    registerControlTools(server, {
      ...control,
      ask: (request) => conversations.askFromTool(conversationId, request),
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
    });
  }

  return server;
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
