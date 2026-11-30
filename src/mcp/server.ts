// Jarvis 自身の設定を変える MCP server。外からは /mcp（app.ts が Access で守る）、
// Jarvis 自身からは同じ handleMcp をネットワークを通さずに呼ぶ（src/agents/jarvis.ts）。
// どちらも同じ tool を通るので、設定を変える口は 1 つしかない。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { listModels } from '../settings/models.ts';
import { settingsPatchSchema, THINKING_LEVELS } from '../settings/schema.ts';
import { settingsStore } from '../settings/store.ts';

/**
 * stateless（session を持たない）の Streamable HTTP。POST ごとに server を作る。
 * 認証はここでは見ない。呼び出し側（app.ts の Access 検証、または Jarvis 自身の in-process 呼び出し）が持つ。
 */
export async function handleMcp(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    // stateless なので SSE の GET と session の DELETE は持たない
    return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  const server = buildServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

function buildServer(): McpServer {
  const server = new McpServer({ name: 'jarvis', version: '0.1.0' });

  server.registerTool(
    'get_settings',
    {
      title: 'Jarvis の設定を読む',
      description: 'いまの Jarvis の設定（model・thinkingLevel・instructions）を返す。',
      annotations: { readOnlyHint: true },
    },
    async () => json(await settingsStore().read()),
  );

  server.registerTool(
    'list_models',
    {
      title: '選べるモデルの一覧',
      description: 'update_settings の model に入れられる "provider/model" の一覧。',
      annotations: { readOnlyHint: true },
    },
    () => json(listModels()),
  );

  server.registerTool(
    'update_settings',
    {
      title: 'Jarvis の設定を変える',
      description:
        '渡した項目だけを書き換え、書き換えたあとの設定全体を返す。model と thinkingLevel は、変更のあとに届いたメッセージから効く。instructions は Jarvis の基本の指示の後ろに足される。',
      inputSchema: {
        model: z.string().optional().describe('"provider/model"。list_models の中から選ぶ'),
        thinkingLevel: z.enum(THINKING_LEVELS).optional(),
        instructions: z.string().max(4000).optional().describe('本人が足す指示。空文字で消える'),
      },
      annotations: { idempotentHint: true },
    },
    async (patch) => {
      // Durable Object の RPC を越えると検証エラーの中身が落ちるので、呼ぶ前にここで検証して、
      // モデルが直せるように理由を返す（未知のモデルなど）。
      const parsed = settingsPatchSchema.safeParse(patch);
      if (!parsed.success)
        return { isError: true, content: [{ type: 'text' as const, text: z.prettifyError(parsed.error) }] };
      return json(await settingsStore().update(parsed.data));
    },
  );

  return server;
}

function json(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}
