// The wrapper's own MCP server, given to every harness: tools that tell the clients what to draw (show_ui),
// the visuals on the panel (visual-tools.ts), the words speech recognition should hear right (vocabulary.ts),
// the MCP servers, plugins and skills the owner adds (extensions.ts), and, when the wrapper runs them, the tools for the owner's Mac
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
import { registerVisualTools } from './visual-tools.ts';
import type { VisualBridge } from './visuals.ts';
import { registerVocabularyTools, type VocabularyStore } from './vocabulary.ts';

// The blocks' shape is written once, in valibot (src/ui/blocks.ts). The MCP SDK wants zod, so the JSON schema
// derived from it is turned back into zod for the tool listing; the call itself is checked with valibot.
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
  const server = new McpServer({ name: 'jarvis', version: '0.2.0' });

  server.registerTool(
    SHOW_UI_TOOL,
    {
      title: '返事に UI の部品を添える',
      description:
        '返事に UI の部品を添える。choices は押すとその文字が持ち主の返事として届くボタン、meter は範囲のある量、list は項目の列。画面が部品を描くので、出した部品の中身を文章で繰り返さない。声だけで話しているときは画面に出るだけなので、大事なことは文章でも言う。',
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

function invalid(issues: readonly v.BaseIssue<unknown>[]) {
  const lines = issues.map((issue) => `${v.getDotPath(issue) ?? '(root)'}: ${issue.message}`);
  return { isError: true, content: [{ type: 'text' as const, text: lines.join('\n') }] };
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
