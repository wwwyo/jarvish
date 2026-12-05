// The wrapper's HTTP surface on 127.0.0.1. Binding to the loopback address is not enough on its own: any
// program on the Mac, and any web page through DNS rebinding or a forged request, could reach it and through
// it the Mac. So every request must name this host, a browser request must come from an allowed origin, and
// each route checks a token: clients use the token written at install, harnesses the ones made per session.
import { timingSafeEqual } from 'node:crypto';

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

import { WINDOW_NAME } from '../src/ui/blocks.ts';
import { type Always, checkAlwaysList, MAX_SOUL, unreadText } from './always.ts';
import { MAX_FIELD_VALUE } from './answers.ts';
import { type AssistantNames, assistantRoutes } from './assistant.ts';
import { BUILD } from './build.ts';
import type { ClaudeSignIn } from './claude-code/sign-in.ts';
import type { ControlSetup } from './control/tools.ts';
import { type Conversations, isConversationId } from './conversations.ts';
import { debugRoutes, type DebugSettings } from './debug.ts';
import type { LiveEvent, StoredEvent } from './events.ts';
import type { ExtensionsStore } from './extensions.ts';
import { languageRoutes, type LanguageStore } from './language.ts';
import type { Inspect } from './mcp-inspect.ts';
import type { McpSecrets } from './mcp-secrets.ts';
import { handleMcp } from './mcp.ts';
import { type PluginServerRoutes, settingsRoutes } from './settings.ts';
import { type SetupRouteOptions, setupRoutes } from './setup.ts';
import { OTEL_RELAY_HEADER, OTEL_RELAY_PATH, type Traces } from './telemetry.ts';
import { panelTimingBody } from './timings.ts';
import { claudeHistoryFile, EvalFolder, evalRoutes, type SentenceSources } from './transcription-eval.ts';
import type { VariableSecrets } from './variables.ts';
import { VisualBridge } from './visuals.ts';
import { dropWord, keepWord, renameWord, type VocabularyStore } from './vocabulary.ts';
import { VoiceBridge } from './voice-calls.ts';
import { wordsFor } from './words/index.ts';

export interface AppOptions {
  conversations: Conversations;
  clientToken: string;
  port: number;
  /** Origins allowed to call from a page (the desktop app). Requests without an Origin header are not pages. */
  allowedOrigins: readonly string[];
  /** The words speech recognition should hear right: kept through MCP, read by the voice. */
  vocabulary: VocabularyStore;
  /** The language the owner picked: changed in the settings window, read by the app and the voice. */
  language: LanguageStore;
  /** The MCP servers, plugins and skills the owner adds, kept through MCP. */
  extensions: ExtensionsStore;
  /** Jarvis's Claude Code skills folder, so a skill never takes the name of the owner's own. */
  skillsFolder?: string;
  /** The tools for the owner's Mac, given to every conversation's MCP server. */
  control?: ControlSetup;
  /** Signing Claude Code in from the app; only with the Claude Code harness. */
  signIn?: Pick<ClaudeSignIn, 'status' | 'start' | 'code'>;
  /** SOUL.md and the list of what Jarvis always loads, read and changed by the settings window. */
  always?: Always;
  /** The first-run steps and the settings window's Agent section (setup.ts). */
  setup?: SetupRouteOptions;
  /** Reads what an added MCP server offers, for its page in the settings window (mcp-inspect.ts). */
  inspect?: Inspect;
  /** Keeps the header values the owner types in the settings window (mcp-secrets.ts); tests pass their own. */
  mcpSecrets?: McpSecrets;
  /** Keeps the values of the variables the owner keeps for the servers (variables.ts); tests pass their own. */
  variables?: VariableSecrets;
  /** The MCP servers plugins bring: their tools' settings, and how to reach one to read what it offers. */
  pluginServers?: PluginServerRoutes;
  /** Where the traces go (telemetry.ts), for Claude Code's own sent through here; none while no collector is set. */
  traces?: Traces | null;
  /** The assistant's name and how the owner calls it (assistant.ts). */
  assistant?: AssistantNames;
  /** Debug mode (debug.ts): switched in the settings window, its tools on the MCP server; the data folder holds
   * the logs it reads. */
  debug?: { settings: DebugSettings; dataDir: string; sentences?: SentenceSources };
}

const messageBody = z.object({
  text: z.string().trim().min(1).max(20_000),
  key: z.string().min(1).max(200),
});
/** A model the harness offers, or null for its default. */
const modelBody = z.object({ model: z.string().min(1).max(200).nullable() });
// `values`: what was filled in on a form card, handed to whoever asked and nowhere else (Conversations.answer).
const answerBody = z.object({
  choice: z.string().min(1).max(200),
  values: z.record(z.string().min(1).max(100), z.string().max(MAX_FIELD_VALUE)).optional(),
});
const codeBody = z.object({ code: z.string().min(1).max(512) });
/** What the frame's agent answered, passed on by the app; the frame is the visual's own code, so it is data. */
const visualAnswerBody = z.union([z.object({ result: z.unknown() }), z.object({ error: z.string().max(2_000) })]);
const voiceAnswerBody = z.union([
  z.object({
    result: z.object({
      engine: z.string().max(200),
      voice: z.string().max(200).nullable(),
      engines: z.array(z.object({ id: z.string().max(200), name: z.string().max(200), ready: z.boolean() })).max(50),
      voices: z.array(z.object({ id: z.string().max(300), name: z.string().max(300) })).max(500),
    }),
  }),
  z.object({ error: z.string().max(2_000) }),
]);
const visualChangesBody = z.object({ changes: z.array(z.unknown()).max(50) });
const VISUAL_ID = /^v-[0-9a-f]{8}$/;
/** A frame's answer is cut to this size before it reaches Jarvis anyway. */
const MAX_VISUAL_BODY = 256_000;
/** The largest batch of Claude Code's own traces taken. */
const MAX_TRACE_BODY = 4_000_000;

export function createApp(options: AppOptions): Hono {
  const { conversations, clientToken, port } = options;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const origins = new Set(options.allowedOrigins);
  const visuals = new VisualBridge(conversations);
  const voice = new VoiceBridge(conversations);
  const app = new Hono();

  app.use(async (c, next) => {
    const host = c.req.header('host');
    if (!host || !hosts.has(host)) return c.text('forbidden host', 403);
    const origin = c.req.header('origin');
    if (origin !== undefined && !origins.has(origin)) return c.text('forbidden origin', 403);
    await next();
  });

  // build: the commit this Jarvis was built from (null when it runs from a checkout), which desktop:restart checks.
  app.get('/health', (c) => c.json({ ok: true, build: BUILD }));

  // Harnesses: their own tokens, checked by the handlers.
  app.post('/mcp', (c) =>
    handleMcp(c.req.raw, {
      conversations,
      visuals,
      vocabulary: options.vocabulary,
      extensions: options.extensions,
      skillsFolder: options.skillsFolder,
      mcpSecrets: options.mcpSecrets,
      variables: options.variables,
      control: options.control,
      debug: options.debug,
      language: options.language,
      voice,
      ...(options.setup ? { setup: options.setup } : {}),
    }),
  );
  app.all('/mcp', (c) => c.text('method not allowed', 405, { Allow: 'POST' }));

  // Claude Code's own traces, sent here with its session's MCP token and on to the owner's collector with its
  // headers, so the collector's key never enters Claude Code's environment (telemetry.ts). Only while one is set.
  app.post(OTEL_RELAY_PATH, async (c) => {
    const token = c.req.header(OTEL_RELAY_HEADER);
    if (!token || conversations.conversationForMcpToken(token) === null) return c.text('unauthorized', 401);
    if (!options.traces) return c.text('no collector', 404);
    const body = await boundedJson(c.req.raw, MAX_TRACE_BODY);
    if (!body || typeof body !== 'object' || !Array.isArray((body as { resourceSpans?: unknown }).resourceSpans)) {
      return c.text('bad traces', 400);
    }
    void options.traces.forward(JSON.stringify(body));
    return c.json({});
  });

  // The desktop app's page runs at its own origin (tauri://localhost) and calls here across origins.
  const pageCors = cors({
    origin: (origin) => (origins.has(origin) ? origin : null),
    allowMethods: ['GET', 'POST'],
    allowHeaders: ['authorization', 'content-type', 'last-event-id'],
    maxAge: 600,
  });
  app.use('/conversations/*', pageCors);
  app.use('/claude/*', pageCors);

  // Signing Claude Code in from the app, with the install token. Not there for other harnesses (404).
  app.use('/claude/*', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    await next();
  });
  const signIn = options.signIn;
  if (signIn) {
    app.get('/claude/sign-in', async (c) => c.json(await signIn.status()));
    app.post('/claude/sign-in', async (c) => c.json(await signIn.start()));
    app.post('/claude/sign-in/code', async (c) => {
      const parsed = codeBody.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.text('bad code', 400);
      return signIn.code(parsed.data.code) ? c.body(null, 204) : c.text('no sign-in waiting for a code', 409);
    });
  }

  // Clients (the app, the voice): the install token, which only the owner's account can read.
  app.use('/conversations/*', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    if (!isConversationId(c.req.path.split('/')[2] ?? '')) return c.text('bad conversation id', 400);
    await next();
  });

  // The settings window: what the owner added to Jarvis, read and changed with the same install token. The
  // owner's click in that window is the yes, so these never ask on the card.
  for (const path of ['/extensions', '/extensions/*']) {
    app.use(
      path,
      cors({
        origin: (origin) => (origins.has(origin) ? origin : null),
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE'],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: 600,
      }),
    );
    app.use(path, async (c, next) => {
      const token = bearerOf(c.req.header('authorization'));
      if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
      await next();
    });
  }
  app.route(
    '/extensions',
    settingsRoutes(
      options.extensions,
      options.language,
      options.inspect,
      options.pluginServers,
      options.mcpSecrets,
      options.skillsFolder,
      options.variables,
    ),
  );

  // The owner's setup: the first-run steps and the settings window's Agent section, with the install token.
  for (const path of ['/setup', '/setup/*']) {
    app.use(
      path,
      cors({
        origin: (origin) => (origins.has(origin) ? origin : null),
        allowMethods: ['GET', 'PUT', 'POST', 'DELETE'],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: 600,
      }),
    );
    app.use(path, async (c, next) => {
      const token = bearerOf(c.req.header('authorization'));
      if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
      if (!options.setup) return c.text('not here', 404);
      await next();
    });
  }
  if (options.setup) app.route('/setup', setupRoutes(options.setup));

  // The language Jarvis answers in: picked in the settings window, read by the app's windows and the voice.
  app.use(
    '/language',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['GET', 'PUT'],
      allowHeaders: ['authorization', 'content-type'],
      maxAge: 600,
    }),
  );
  app.use('/language', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    await next();
  });
  app.route('/language', languageRoutes(options.language));

  // The assistant's name, its calling and the voice's commands: read by the voice, changed by the first-run steps and
  // the settings window, with the install token. The owner's own save is the yes.
  app.use(
    '/assistant',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['GET', 'PUT'],
      allowHeaders: ['authorization', 'content-type'],
      maxAge: 600,
    }),
  );
  app.use('/assistant', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    if (!options.assistant) return c.text('not here', 404);
    await next();
  });
  if (options.assistant) app.route('/assistant', assistantRoutes(options.assistant));

  // Debug mode, switched in the settings window with the install token. The owner's own switch is the yes.
  app.use(
    '/debug/*',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['GET', 'PUT', 'POST'],
      allowHeaders: ['authorization', 'content-type'],
      maxAge: 600,
    }),
  );
  app.use('/debug/*', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    if (!options.debug) return c.text('not here', 404);
    await next();
  });
  if (options.debug) {
    // The transcription test (transcription-eval.ts): its sets, recordings and runs in the data folder.
    app.route(
      '/debug/eval',
      evalRoutes({
        settings: options.debug.settings,
        folder: new EvalFolder(options.debug.dataDir),
        sources: options.debug.sentences ?? { jarvis: () => [], claudeHistory: claudeHistoryFile() },
        language: () => options.language.language(),
      }),
    );
    app.route('/debug', debugRoutes(options.debug.settings, { dataDir: options.debug.dataDir }));
  }

  // The voice: the words to hint to speech recognition, with the same install token. The settings window adds,
  // fixes and removes them too; the owner's own click there is the yes.
  app.use(
    '/vocabulary',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['GET', 'PUT', 'DELETE'],
      allowHeaders: ['authorization', 'content-type'],
      maxAge: 600,
    }),
  );
  app.use('/vocabulary', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    await next();
  });
  app.get('/vocabulary', (c) => c.json({ words: options.vocabulary.words() }));
  app.put('/vocabulary', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    // With `was`, the word itself is respelled.
    if (body && typeof body === 'object' && 'was' in body) {
      const renamed = renameWord(options.vocabulary, body);
      if (renamed === 'no-such-word') return c.json({ error: renamed }, 404);
      if (renamed === 'taken') return c.json({ error: renamed }, 409);
      if (renamed !== 'renamed') return c.json({ error: renamed }, 400);
      return c.json({ words: options.vocabulary.words() });
    }
    const kept = keepWord(options.vocabulary, body);
    if (kept === 'bad-word' || kept === 'full') return c.json({ error: kept }, 400);
    return c.json({ words: options.vocabulary.words() });
  });
  app.delete('/vocabulary', async (c) => {
    if (!dropWord(options.vocabulary, await c.req.json().catch(() => null)))
      return c.json({ error: 'no-such-word' }, 404);
    return c.json({ words: options.vocabulary.words() });
  });

  // The settings window: what Jarvis always loads, with the install token. The owner's own save is the yes.
  for (const path of ['/always', '/always/*']) {
    app.use(
      path,
      cors({
        origin: (origin) => (origins.has(origin) ? origin : null),
        allowMethods: ['GET', 'PUT'],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: 600,
      }),
    );
    app.use(path, async (c, next) => {
      const token = bearerOf(c.req.header('authorization'));
      if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
      if (!options.always) return c.text('not here', 404);
      await next();
    });
  }
  app.get('/always', (c) => {
    const always = options.always as Always;
    const { items, broken } = always.list.read();
    return c.json({
      items,
      ...(broken ? { broken: unreadText({ why: broken }, wordsFor(options.language.language())) } : {}),
      soul: always.soulPath,
      soulText: always.soulText(),
      servers: options.extensions.extensions().mcpServers.map((server) => server.name),
    });
  });
  app.put('/always', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { items?: unknown } | null;
    const items = checkAlwaysList(body?.items, wordsFor(options.language.language()));
    if (typeof items === 'string') return c.json({ error: items }, 400);
    (options.always as Always).list.write(items);
    return c.json({ items });
  });
  // SOUL.md as the owner rewrote it in the settings window.
  app.put('/always/soul', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { text?: unknown } | null;
    const text = body?.text;
    if (typeof text !== 'string' || text.length > MAX_SOUL) {
      return c.json({ error: wordsFor(options.language.language()).always.soulTooLong(MAX_SOUL) }, 400);
    }
    const always = options.always as Always;
    if (!always.writeSoul(text))
      return c.json({ error: wordsFor(options.language.language()).always.soulNotKept }, 500);
    return c.json({ soulText: always.soulText() });
  });

  app.post('/conversations/:id/messages', async (c) => {
    const parsed = messageBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad message', 400);
    const result = await conversations.send(c.req.param('id'), parsed.data.text, parsed.data.key);
    return 'turnId' in result ? c.json(result, 202) : c.json(result, 200);
  });

  app.get('/conversations/:id/events', (c) => {
    const after = Number(c.req.query('after') ?? c.req.header('last-event-id') ?? 0);
    const from = Number.isSafeInteger(after) && after > 0 ? after : 0;
    return streamSSE(c, async (stream) => {
      const queue: (StoredEvent | LiveEvent)[] = [];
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
            // A live event has no seq: it is never replayed, so it carries no id to resume from.
            if (!('seq' in event)) {
              await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
              continue;
            }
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
    const parsed = answerBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad answer', 400);
    const { choice, values } = parsed.data;
    const taken = await conversations.answer(c.req.param('id'), c.req.param('askId'), choice, values);
    return taken ? c.body(null, 204) : c.text('no such open question', 404);
  });

  app.post('/conversations/:id/visual-calls/:callId', async (c) => {
    const body = await boundedJson(c.req.raw, MAX_VISUAL_BODY);
    const parsed = visualAnswerBody.safeParse(body);
    if (!parsed.success) return c.text('bad answer', 400);
    const answer =
      'error' in parsed.data
        ? { ok: false as const, message: `It failed inside the visual: ${parsed.data.error}` }
        : { ok: true as const, result: parsed.data.result };
    const taken = visuals.answer(c.req.param('id'), c.req.param('callId'), answer);
    return taken ? c.body(null, 204) : c.text('no such call', 404);
  });

  app.post('/conversations/:id/voice-calls/:callId', async (c) => {
    const parsed = voiceAnswerBody.safeParse(await boundedJson(c.req.raw, MAX_VISUAL_BODY));
    if (!parsed.success) return c.text('bad answer', 400);
    const answer =
      'error' in parsed.data
        ? { ok: false as const, message: parsed.data.error }
        : { ok: true as const, result: parsed.data.result };
    const taken = voice.answer(c.req.param('id'), c.req.param('callId'), answer);
    return taken ? c.body(null, 204) : c.text('no such call', 404);
  });

  app.post('/conversations/:id/visuals/:visualId/changes', async (c) => {
    const visualId = c.req.param('visualId');
    if (!VISUAL_ID.test(visualId)) return c.text('bad visual id', 400);
    const parsed = visualChangesBody.safeParse(await boundedJson(c.req.raw, MAX_VISUAL_BODY));
    if (!parsed.success) return c.text('bad changes', 400);
    if (conversations.visualTitle(c.req.param('id'), visualId) === null) return c.text('no such visual', 404);
    visuals.record(c.req.param('id'), visualId, parsed.data.changes);
    return c.body(null, 204);
  });

  // The windows something shows in, read from the conversation's record, the one last added to or redrawn last:
  // the app opens them again when it starts, so they outlast a restart with nothing more kept.
  app.get('/conversations/:id/windows', (c) =>
    c.json({ windows: conversations.windows(c.req.param('id')).map(({ window, title }) => ({ window, title })) }),
  );

  // The owner closed a window on the Mac: what showed in it is gone, and Jarvis is told its visuals are closed.
  app.post('/conversations/:id/windows/:window/close', (c) => {
    const id = c.req.param('id');
    const window = c.req.param('window');
    if (!WINDOW_NAME.test(window)) return c.text('bad window name', 400);
    if (!conversations.windowOpen(id, window)) return c.text('no such window', 404);
    for (const visualId of conversations.closeWindow(id, window)) visuals.forget(id, visualId);
    return c.body(null, 204);
  });

  app.get('/conversations/:id/models', (c) => c.json(conversations.models(c.req.param('id'))));

  app.post('/conversations/:id/model', async (c) => {
    const parsed = modelBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad model', 400);
    const taken = await conversations.setModel(c.req.param('id'), parsed.data.model);
    return taken ? c.body(null, 204) : c.text('no such model', 404);
  });

  // Gets the conversation ready for a message on its way (the owner started talking): see Conversations.warm.
  app.post('/conversations/:id/warm', (c) => {
    conversations.warm(c.req.param('id'));
    return c.body(null, 202);
  });

  // What the panel measured for a turn started by voice, for the turn's trace (timings.ts).
  app.post('/conversations/:id/timings', async (c) => {
    const parsed = panelTimingBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad timing', 400);
    conversations.panelTiming(parsed.data);
    return c.body(null, 204);
  });

  app.post('/conversations/:id/abort', async (c) => {
    await conversations.abort(c.req.param('id'));
    return c.body(null, 204);
  });

  // The context window opened from the panel's meter: what fills the context, row by row.
  app.get('/conversations/:id/context', async (c) =>
    c.json({ detail: await conversations.contextDetail(c.req.param('id')) }),
  );

  return app;
}

/** The body as JSON, or null when it is not JSON or longer than `max` bytes. */
async function boundedJson(request: Request, max: number): Promise<unknown> {
  const body = await request.arrayBuffer().catch(() => null);
  if (!body || body.byteLength > max) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body)) as unknown;
  } catch {
    return null;
  }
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
