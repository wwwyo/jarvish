// The wrapper's HTTP surface on 127.0.0.1. Binding to the loopback address is not enough on its own: any
// program on the Mac, and any web page through DNS rebinding or a forged request, could reach it and through
// it the Mac. So every request must name this host, a browser request must come from an allowed origin, and
// each route checks a token: clients use the token written at install, harnesses the ones made per session.
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import * as v from 'valibot';
import type { ControlSetup } from './control/tools.ts';
import { type Conversations, isConversationId } from './conversations.ts';
import type { StoredEvent } from './events.ts';
import { handleMcp } from './mcp.ts';

/** Answers a harness hook. Null when the token belongs to no running session. */
export type HookHandler = (token: string, payload: unknown) => Promise<{ output: unknown } | null>;

export interface AppOptions {
  conversations: Conversations;
  clientToken: string;
  port: number;
  /** Origins allowed to call from a page (the desktop app). Requests without an Origin header are not pages. */
  allowedOrigins: readonly string[];
  hooks?: HookHandler;
  /** The tools for the owner's Mac, given to every conversation's MCP server. */
  control?: ControlSetup;
}

const messageBody = v.object({
  text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(20_000)),
  key: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
});
const answerBody = v.object({ choice: v.pipe(v.string(), v.minLength(1), v.maxLength(200)) });

export function createApp(options: AppOptions): Hono {
  const { conversations, clientToken, port } = options;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const origins = new Set(options.allowedOrigins);
  const app = new Hono();

  app.use(async (c, next) => {
    const host = c.req.header('host');
    if (!host || !hosts.has(host)) return c.text('forbidden host', 403);
    const origin = c.req.header('origin');
    if (origin !== undefined && !origins.has(origin)) return c.text('forbidden origin', 403);
    await next();
  });

  app.get('/health', (c) => c.json({ ok: true }));

  // Harnesses: their own tokens, checked by the handlers.
  app.post('/mcp', (c) => handleMcp(c.req.raw, conversations, options.control));
  app.all('/mcp', (c) => c.text('method not allowed', 405, { Allow: 'POST' }));
  app.post('/hooks', async (c) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !options.hooks) return c.text('unauthorized', 401);
    const payload = await c.req.json().catch(() => undefined);
    if (payload === undefined) return c.text('bad json', 400);
    const handled = await options.hooks(token, payload);
    if (!handled) return c.text('unauthorized', 401);
    return c.json(handled.output ?? {});
  });

  // The desktop app's page runs at its own origin (tauri://localhost) and calls here across origins.
  app.use(
    '/conversations/*',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['GET', 'POST'],
      allowHeaders: ['authorization', 'content-type', 'last-event-id'],
      maxAge: 600,
    }),
  );

  // Clients (the app, the voice): the install token, which only the owner's account can read.
  app.use('/conversations/*', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    if (!isConversationId(c.req.path.split('/')[2] ?? '')) return c.text('bad conversation id', 400);
    await next();
  });

  app.post('/conversations/:id/messages', async (c) => {
    const parsed = v.safeParse(messageBody, await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad message', 400);
    const result = await conversations.send(c.req.param('id'), parsed.output.text, parsed.output.key);
    return 'turnId' in result ? c.json(result, 202) : c.json(result, 200);
  });

  app.get('/conversations/:id/events', (c) => {
    const after = Number(c.req.query('after') ?? c.req.header('last-event-id') ?? 0);
    const from = Number.isSafeInteger(after) && after > 0 ? after : 0;
    return streamSSE(c, async (stream) => {
      const queue: StoredEvent[] = [];
      let wake: (() => void) | null = null;
      const stop = conversations.follow(c.req.param('id'), from, (event) => {
        queue.push(event);
        wake?.();
      });
      stream.onAbort(() => {
        stop();
        wake?.();
      });
      try {
        while (!stream.aborted) {
          const event = queue.shift();
          if (event) {
            const { seq, ...rest } = event;
            await stream.writeSSE({ id: String(seq), event: event.type, data: JSON.stringify(rest) });
            continue;
          }
          let timer: ReturnType<typeof setTimeout> | undefined;
          await new Promise<void>((resolve) => {
            wake = resolve;
            // A comment line now and then keeps idle connections open through proxies and sleep.
            timer = setTimeout(resolve, 15_000);
          });
          clearTimeout(timer);
          wake = null;
          if (queue.length === 0 && !stream.aborted) await stream.write(': keep-alive\n\n');
        }
      } finally {
        stop();
      }
    });
  });

  app.post('/conversations/:id/answers/:askId', async (c) => {
    const parsed = v.safeParse(answerBody, await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad answer', 400);
    const taken = await conversations.answer(c.req.param('id'), c.req.param('askId'), parsed.output.choice);
    return taken ? c.body(null, 204) : c.text('no such open question', 404);
  });

  app.post('/conversations/:id/abort', async (c) => {
    await conversations.abort(c.req.param('id'));
    return c.body(null, 204);
  });

  return app;
}

function bearerOf(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match?.[1] ?? null;
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
