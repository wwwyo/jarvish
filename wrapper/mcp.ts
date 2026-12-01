// The wrapper's own MCP server, given to every harness: tools that tell the clients what to draw (show_ui,
// show_visual), and, when the wrapper runs them, the tools for the owner's Mac (control/tools.ts). The token in the request says which
// conversation the call belongs to, so a harness never passes conversation ids around.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { toJsonSchema } from '@valibot/to-json-schema';
import * as v from 'valibot';
import { z } from 'zod';
import { SHOW_UI_TOOL, SHOW_VISUAL_TOOL, showUiInputSchema, showVisualInputSchema } from '../src/ui/blocks.ts';
import { type ControlSetup, registerControlTools } from './control/tools.ts';
import type { Conversations } from './conversations.ts';

// The blocks' shape is written once, in valibot (src/ui/blocks.ts). The MCP SDK wants zod, so the JSON schema
// derived from it is turned back into zod for the tool listing; the call itself is checked with valibot.
const showUiShape = (z.fromJSONSchema(toJsonSchema(showUiInputSchema) as never) as z.ZodObject).shape;
const showVisualShape = (z.fromJSONSchema(toJsonSchema(showVisualInputSchema) as never) as z.ZodObject).shape;

/** Stateless Streamable HTTP, one server per POST, like the settings server it replaces. */
export async function handleMcp(
  request: Request,
  conversations: Conversations,
  control?: ControlSetup,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const token = bearer(request);
  const conversationId = token ? conversations.conversationForMcpToken(token) : null;
  if (!conversationId) return new Response('unauthorized', { status: 401 });

  const server = buildServer(conversations, conversationId, control);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

function buildServer(conversations: Conversations, conversationId: string, control?: ControlSetup): McpServer {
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

  server.registerTool(
    SHOW_VISUAL_TOOL,
    {
      title: '見た目で伝える',
      description: VISUAL_DESCRIPTION,
      inputSchema: showVisualShape,
    },
    async (input) => {
      const parsed = v.safeParse(showVisualInputSchema, input);
      if (!parsed.success) return invalid(parsed.issues);
      await conversations.emitFromTool(conversationId, (turnId) => ({
        type: 'visual',
        turnId,
        title: parsed.output.title,
        html: parsed.output.html,
      }));
      return { content: [{ type: 'text' as const, text: 'shown' }] };
    },
  );

  if (control) {
    registerControlTools(server, {
      ...control,
      ask: (request) => conversations.askFromTool(conversationId, request),
      notice: (kind, message) => conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
    });
  }

  return server;
}

const VISUAL_DESCRIPTION = `持ち主に「見せて」「図で」「ビジュアルで」と頼まれたときに、自由な見た目で答える。html は <body> の中身（または完全な HTML 文書）。スクリプト・SVG・canvas・CSS アニメーションが使える。
アプリの隔離された枠で描かれ、ネットワーク・外部ファイル・画像の URL は使えない（画像は SVG か data: URL で書く）。
前もって読み込まれているもの（使わなくてもよい）:
- window.React と window.ReactDOM
- window.html: htm を React に結んだもの。JSX の代わりに html\`<\${UI.Button} onClick=\${f}>押す</\${UI.Button}>\` と書ける
- window.UI: UI SDK（@ui-sdk/react）の部品。Button, Tabs, Accordion, Meter, Progress, Slider, Switch, Select, Listbox, Tooltip, Popover など
- window.render(element): body の #root に React の要素を描く
選択肢を出して返事をもらうだけなら show_ui の choices を使う。描いた中身は文章で繰り返さず、要点だけ話す。`;

function invalid(issues: readonly v.BaseIssue<unknown>[]) {
  const lines = issues.map((issue) => `${v.getDotPath(issue) ?? '(root)'}: ${issue.message}`);
  return { isError: true, content: [{ type: 'text' as const, text: lines.join('\n') }] };
}

function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}
