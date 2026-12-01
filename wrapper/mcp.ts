// The wrapper's own MCP server, given to every harness. Its tools do not act on the Mac: they tell the
// clients what to draw (show_ui) or that Jarvis should go quiet. The token in the request says which
// conversation the call belongs to, so a harness never passes conversation ids around.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { toJsonSchema } from '@valibot/to-json-schema';
import * as v from 'valibot';
import { z } from 'zod';
import { SHOW_UI_TOOL, showUiInputSchema } from '../src/ui/blocks.ts';
import type { Conversations } from './conversations.ts';

export const QUIET_TOOL = 'quiet';

// The blocks' shape is written once, in valibot (src/ui/blocks.ts). The MCP SDK wants zod, so the JSON schema
// derived from it is turned back into zod for the tool listing; the call itself is checked with valibot.
const showUiShape = (z.fromJSONSchema(toJsonSchema(showUiInputSchema) as never) as z.ZodObject).shape;

/** Stateless Streamable HTTP, one server per POST, like the settings server it replaces. */
export async function handleMcp(request: Request, conversations: Conversations): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const token = bearer(request);
  const conversationId = token ? conversations.conversationForMcpToken(token) : null;
  if (!conversationId) return new Response('unauthorized', { status: 401 });

  const server = buildServer(conversations, conversationId);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

function buildServer(conversations: Conversations, conversationId: string): McpServer {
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
      if (!parsed.success) {
        const issues = parsed.issues.map((issue) => `${v.getDotPath(issue) ?? '(root)'}: ${issue.message}`);
        return { isError: true, content: [{ type: 'text' as const, text: issues.join('\n') }] };
      }
      await conversations.emitFromTool(conversationId, (turnId) => ({
        type: 'ui',
        turnId,
        blocks: parsed.output.blocks,
      }));
      return { content: [{ type: 'text' as const, text: 'shown' }] };
    },
  );

  server.registerTool(
    QUIET_TOOL,
    {
      title: '静かにする',
      description:
        '持ち主に「黙って」「静かに」と言われたときに呼ぶ。読み上げを止め、名前を呼ばれるまで声では返事をしない。呼んだあとは何も言わずに返事を終える。',
      annotations: { idempotentHint: true },
    },
    async () => {
      await conversations.emitFromTool(conversationId, (turnId) => ({ type: 'quiet', turnId }));
      return { content: [{ type: 'text' as const, text: 'quiet' }] };
    },
  );

  return server;
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
