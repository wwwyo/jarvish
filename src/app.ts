// HTTP の入口（route map）。画面は wrangler.jsonc の assets が配り、ここに来るのは /agents/* と /mcp だけ。
import { createAgentRouter } from '@flue/runtime/routing';
import { Hono } from 'hono';
import { verifyAccess } from './access.ts';
import { Jarvis } from './agents/jarvis.ts';
import { handleMcp } from './mcp/server.ts';

const app = new Hono<{ Bindings: Env }>();

// 本人だけが入れる。vite dev（ローカル）では Access の前に立たないので検証を外す。
app.use('*', async (c, next) => {
  if (import.meta.env.DEV) return next();
  if (!(await verifyAccess(c.req.raw, c.env))) return c.text('Forbidden', 403);
  return next();
});

// 会話は /agents/jarvis/<会話 id>。画面は既定で 'main' を使う。
app.route('/agents/jarvis', createAgentRouter(Jarvis));

// Jarvis の設定を変える MCP。
app.all('/mcp', (c) => handleMcp(c.req.raw));

export default app;
