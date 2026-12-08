import { timingSafeEqual } from 'node:crypto';

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

import { EDGE_CARD_KINDS } from '../src/edge-card.ts';
import { EFFORTS } from '../src/effort.ts';
import { INBOX_ID } from '../src/inbox.ts';
import { SPACE_NAME, spaceNameSchema } from '../src/ui/visual.ts';
import { type Always, checkAlwaysList, MAX_SOUL, unreadText } from './always.ts';
import { MAX_FIELD_VALUE } from './answers.ts';
import { type AssistantNames, assistantRoutes } from './assistant.ts';
import { BOARD_PAGE_PATH, type BoardPage, boardPageRoutes } from './board-page.ts';
import { type BoardLink, boardRoutes } from './board.ts';
import { BUILD } from './build.ts';
import type { ClaudeSignIn } from './claude-code/sign-in.ts';
import type { ControlSetup } from './control/tools.ts';
import { type Conversations, isConversationId } from './conversations.ts';
import { debugWorks, secretValues } from './debug-works.ts';
import { debugRoutes, type DebugSettings } from './debug.ts';
import { type Dictation, dictationBody } from './dictation.ts';
import type { LiveEvent, StoredEvent } from './events.ts';
import type { ExtensionsStore } from './extensions.ts';
import { type Inbox, inboxRoutes } from './inbox.ts';
import { languageRoutes, type LanguageStore } from './language.ts';
import type { Inspect } from './mcp-inspect.ts';
import type { McpSecrets } from './mcp-secrets.ts';
import { handleMcp } from './mcp.ts';
import { memoryRoutes, type MemorySetup } from './memory/routes.ts';
import { scheduleRoutes, type Schedules } from './schedules.ts';
import { type PluginServerRoutes, settingsRoutes } from './settings.ts';
import { type SetupRouteOptions, setupRoutes } from './setup.ts';
import { OTEL_RELAY_HEADER, OTEL_RELAY_PATH, type Traces } from './telemetry.ts';
import { panelTimingBody } from './timings.ts';
import { claudeHistoryFile, EvalFolder, evalRoutes, type SentenceSources } from './transcription-eval.ts';
import { type VariableSecrets, variableSecrets } from './variables.ts';
import { VisualFetch, visualFetchBody } from './visual-fetch.ts';
import { VisualBridge } from './visuals.ts';
import { dropWord, keepWord, renameWord, type VocabularyStore } from './vocabulary.ts';
import { VoiceBridge } from './voice-calls.ts';
import { wordsFor } from './words/index.ts';
import type { Works } from './work.ts';

export interface AppOptions {
  conversations: Conversations;
  clientToken: string;
  port: number;
  allowedOrigins: readonly string[];
  vocabulary: VocabularyStore;
  language: LanguageStore;
  extensions: ExtensionsStore;
  skillsFolder?: string;
  control?: ControlSetup;
  signIn?: Pick<ClaudeSignIn, 'status' | 'start' | 'code'>;
  always?: Always;
  memory?: MemorySetup;
  setup?: SetupRouteOptions;
  inspect?: Inspect;
  mcpSecrets?: McpSecrets;
  variables?: VariableSecrets;
  pluginServers?: PluginServerRoutes;
  traces?: Traces | null;
  assistant?: AssistantNames;
  debug?: { settings: DebugSettings; dataDir: string; sentences?: SentenceSources };
  works?: Works;
  board?: BoardLink;
  boardPage?: BoardPage;
  inbox?: Inbox;
  schedules?: Schedules;
  dictation?: Pick<Dictation, 'tidy' | 'warm'>;
}

const edgeCardSchema = z.object({ kind: z.enum(EDGE_CARD_KINDS), id: z.string().min(1).max(100) });
const messageBody = z.object({
  text: z.string().trim().min(1).max(20_000),
  key: z.string().min(1).max(200),
  voice: z.boolean().optional(),
  looking: spaceNameSchema.nullable().optional(),
  card: edgeCardSchema.nullable().optional(),
});
const seenBody = z.object({ inbox: z.string().regex(INBOX_ID) });
const modelBody = z.object({ model: z.string().min(1).max(200).nullable() });
const effortBody = z.object({ effort: z.enum(EFFORTS).nullable() });
const answerBody = z.object({
  choice: z.string().min(1).max(200),
  values: z.record(z.string().min(1).max(100), z.string().max(MAX_FIELD_VALUE)).optional(),
});
const codeBody = z.object({ code: z.string().min(1).max(512) });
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
const visualErrorsBody = z.object({ errors: z.array(z.string().min(1).max(1_000)).min(1).max(10) });
const VISUAL_ID = /^v-[0-9a-f]{8}$/;
const MAX_VISUAL_BODY = 256_000;
const MAX_TRACE_BODY = 4_000_000;

export function createApp(options: AppOptions): Hono {
  const { conversations, clientToken, port } = options;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const origins = new Set(options.allowedOrigins);
  const visuals = new VisualBridge(conversations);
  const voice = new VoiceBridge(conversations);
  const visualFetch = new VisualFetch({
    hosts: (conversationId, visualId) => conversations.visualHosts(conversationId, visualId),
    title: (conversationId, visualId) => conversations.visualTitle(conversationId, visualId),
    ...(options.setup ? { reads: options.setup.setup.visualReads } : {}),
    action: (conversationId, request) => conversations.actionApart(conversationId, request),
    readVariable: (name) => (options.variables ?? variableSecrets).read(name),
    words: () => wordsFor(options.language.language()),
  });
  const app = new Hono();

  app.use(async (c, next) => {
    const host = c.req.header('host');
    if (!host || !hosts.has(host)) return c.text('forbidden host', 403);
    const origin = c.req.header('origin');
    const ownPage = isBoardPage(c.req.path) && origin === `http://${host}`;
    if (origin !== undefined && !origins.has(origin) && !ownPage) return c.text('forbidden origin', 403);
    await next();
  });

  app.get('/health', (c) => c.json({ ok: true, build: BUILD }));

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
      ...(options.works ? { works: options.works } : {}),
      ...(options.memory ? { memory: options.memory } : {}),
      ...(options.board ? { board: options.board } : {}),
      ...(options.inbox ? { inbox: options.inbox } : {}),
      ...(options.schedules ? { schedules: options.schedules } : {}),
    }),
  );
  app.all('/mcp', (c) => c.text('method not allowed', 405, { Allow: 'POST' }));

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

  const pageCors = cors({
    origin: (origin) => (origins.has(origin) ? origin : null),
    allowMethods: ['GET', 'POST'],
    allowHeaders: ['authorization', 'content-type', 'last-event-id'],
    maxAge: 600,
  });
  app.use('/conversations/*', pageCors);
  app.use('/claude/*', pageCors);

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

  app.use('/conversations/*', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    if (!isConversationId(c.req.path.split('/')[2] ?? '')) return c.text('bad conversation id', 400);
    await next();
  });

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

  for (const path of ['/memory', '/memory/*']) {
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
      if (!options.memory) return c.text('not here', 404);
      await next();
    });
  }
  if (options.memory) app.route('/memory', memoryRoutes(options.memory));

  for (const path of ['/inbox', '/inbox/*']) {
    app.use(
      path,
      cors({
        origin: (origin) => (origins.has(origin) ? origin : null),
        allowMethods: ['GET', 'POST'],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: 600,
      }),
    );
    app.use(path, async (c, next) => {
      const token = bearerOf(c.req.header('authorization'));
      if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
      if (!options.inbox) return c.text('not here', 404);
      await next();
    });
  }
  if (options.inbox) app.route('/inbox', inboxRoutes(options.inbox));

  for (const path of ['/schedules', '/schedules/*']) {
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
      if (!options.schedules) return c.text('not here', 404);
      await next();
    });
  }
  if (options.schedules) app.route('/schedules', scheduleRoutes(options.schedules));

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

  app.use(
    '/board',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['GET', 'PUT'],
      allowHeaders: ['authorization', 'content-type'],
      maxAge: 600,
    }),
  );
  app.use('/board', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    if (!options.board) return c.text('not here', 404);
    await next();
  });
  if (options.board) app.route('/board', boardRoutes(options.board));

  app.use(
    '/board/page',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['POST'],
      allowHeaders: ['authorization'],
      maxAge: 600,
    }),
  );
  app.post('/board/page', (c) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    const ticket = options.boardPage?.ticket() ?? null;
    return ticket ? c.json({ ticket }) : c.text('the board is off', 409);
  });
  if (options.boardPage) app.route(BOARD_PAGE_PATH, boardPageRoutes(options.boardPage));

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
    app.route(
      '/debug/eval',
      evalRoutes({
        settings: options.debug.settings,
        folder: new EvalFolder(options.debug.dataDir),
        sources: options.debug.sentences ?? { jarvis: () => [], claudeHistory: claudeHistoryFile() },
        language: () => options.language.language(),
      }),
    );
    const { settings } = options.debug;
    const works = options.works;
    app.get('/debug/works', (c) => {
      if (!settings.on()) return c.json({ error: 'off' }, 409);
      return c.json({ works: debugWorks(works?.all() ?? [], secretValues(process.env)) });
    });
    app.route('/debug', debugRoutes(settings, { dataDir: options.debug.dataDir }));
  }

  app.use(
    '/dictation/*',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      allowMethods: ['POST'],
      allowHeaders: ['authorization', 'content-type'],
      maxAge: 600,
    }),
  );
  app.use('/dictation/*', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token || !sameSecret(token, clientToken)) return c.text('unauthorized', 401);
    await next();
  });
  app.post('/dictation/warm', (c) => {
    options.dictation?.warm();
    return c.body(null, 204);
  });
  app.post('/dictation', async (c) => {
    const body = dictationBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-dictation' }, 400);
    return c.json(
      options.dictation ? await options.dictation.tidy(body.data) : { text: body.data.text, tidied: false },
    );
  });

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
    const { text, key, voice, looking, card } = parsed.data;
    const result = await conversations.send(c.req.param('id'), text, key, { voice, looking, card });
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

  app.post('/conversations/:id/answers/:actionId', async (c) => {
    const parsed = answerBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad answer', 400);
    const { choice, values } = parsed.data;
    const taken = await conversations.answer(c.req.param('id'), c.req.param('actionId'), choice, values);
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

  app.post('/conversations/:id/visuals/:visualId/errors', async (c) => {
    const visualId = c.req.param('visualId');
    if (!VISUAL_ID.test(visualId)) return c.text('bad visual id', 400);
    const parsed = visualErrorsBody.safeParse(await boundedJson(c.req.raw, MAX_VISUAL_BODY));
    if (!parsed.success) return c.text('bad errors', 400);
    if (conversations.visualTitle(c.req.param('id'), visualId) === null) return c.text('no such visual', 404);
    visuals.failed(c.req.param('id'), visualId, parsed.data.errors);
    return c.body(null, 204);
  });

  app.post('/conversations/:id/visuals/:visualId/fetch', async (c) => {
    const visualId = c.req.param('visualId');
    if (!VISUAL_ID.test(visualId)) return c.text('bad visual id', 400);
    const parsed = visualFetchBody.safeParse(await boundedJson(c.req.raw, MAX_VISUAL_BODY));
    if (!parsed.success) return c.text('bad request', 400);
    const fetched = await visualFetch.fetch(c.req.param('id'), visualId, parsed.data);
    return fetched === null ? c.text('no such visual', 404) : c.json(fetched);
  });

  app.get('/conversations/:id/spaces', (c) =>
    c.json({ spaces: conversations.spaces(c.req.param('id')).map(({ space, title }) => ({ space, title })) }),
  );

  app.post('/conversations/:id/spaces/:space/close', (c) => {
    const id = c.req.param('id');
    const space = c.req.param('space');
    if (!SPACE_NAME.test(space)) return c.text('bad space name', 400);
    if (!conversations.spaceOpen(id, space)) return c.text('no such space', 404);
    for (const visualId of conversations.closeSpace(id, space)) visuals.forget(id, visualId);
    return c.body(null, 204);
  });

  app.post('/conversations/:id/seen', async (c) => {
    const parsed = seenBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad item', 400);
    return conversations.seenInbox(c.req.param('id'), parsed.data.inbox)
      ? c.body(null, 204)
      : c.text('no such item', 404);
  });

  app.get('/conversations/:id/past-actions', (c) => c.json({ actions: conversations.pastActions(c.req.param('id')) }));

  app.get('/conversations/:id/listed-spaces', (c) => c.json({ spaces: conversations.listedSpaces(c.req.param('id')) }));

  app.post('/conversations/:id/spaces/:space/open', (c) => {
    const space = c.req.param('space');
    if (!SPACE_NAME.test(space)) return c.text('bad space name', 400);
    return conversations.reopenSpace(c.req.param('id'), space) ? c.body(null, 204) : c.text('no such space', 404);
  });

  app.post('/conversations/:id/spaces/:space/delete', (c) => {
    const id = c.req.param('id');
    const space = c.req.param('space');
    if (!SPACE_NAME.test(space)) return c.text('bad space name', 400);
    const deleted = conversations.deleteSpace(id, space);
    if (deleted === null) return c.text('no such space', 404);
    for (const visualId of deleted.closed) visuals.forget(id, visualId);
    if (deleted.wasOpen) conversations.broadcast(id, { type: 'close-space', space });
    return c.body(null, 204);
  });

  app.get('/conversations/:id/models', (c) => c.json(conversations.models(c.req.param('id'))));

  app.post('/conversations/:id/model', async (c) => {
    const parsed = modelBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad model', 400);
    const taken = await conversations.setModel(c.req.param('id'), parsed.data.model);
    return taken ? c.body(null, 204) : c.text('no such model', 404);
  });

  app.post('/conversations/:id/effort', async (c) => {
    const parsed = effortBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad effort', 400);
    const taken = await conversations.setEffort(c.req.param('id'), parsed.data.effort);
    return taken ? c.body(null, 204) : c.text('effort not offered for this model', 404);
  });

  app.post('/conversations/:id/warm', (c) => {
    conversations.warm(c.req.param('id'));
    return c.body(null, 202);
  });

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

  app.get('/conversations/:id/context', async (c) =>
    c.json({ detail: await conversations.contextDetail(c.req.param('id')) }),
  );

  return app;
}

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

function isBoardPage(path: string): boolean {
  return path === BOARD_PAGE_PATH || path.startsWith(`${BOARD_PAGE_PATH}/`);
}
