import { timingSafeEqual } from 'node:crypto';

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

import { commandModelKey, DEFAULT_COMMAND_MODEL } from '../src/command-model.ts';
import { EDGE_CARD_KINDS } from '../src/edge-card.ts';
import { EFFORTS } from '../src/effort.ts';
import { IMAGE_TYPES, MAX_IMAGE_BASE64, MAX_IMAGES, MAX_THUMB_BASE64 } from '../src/images.ts';
import { FRAME_ID } from '../src/ui/frame.ts';
import { type Always, unreadText } from './always.ts';
import { MAX_FIELD_VALUE } from './answers.ts';
import { appAnswerBody, AppBridge } from './app-calls.ts';
import type { AssistantNames } from './assistant.ts';
import { BUILD } from './build.ts';
import type { ClaudeSignIn } from './claude-code/sign-in.ts';
import { type CliResult, macOpenCommand, type OpenAction } from './control/open.ts';
import { DEFAULT_POLICY } from './control/policy.ts';
import { snapshotFor } from './control/snapshot.ts';
import type { ControlSetup } from './control/tools.ts';
import { type Conversations, isConversationId } from './conversations.ts';
import { debugWorks, secretValues } from './debug-works.ts';
import { debugRoutes, type DebugSettings, type RestartPlace } from './debug.ts';
import type { LiveEvent, StoredEvent } from './events.ts';
import type { ExtensionsStore } from './extensions.ts';
import { fieldAnswerBody, Fields } from './field.ts';
import { FrameFetch, frameFetchBody } from './frame-fetch.ts';
import type { Frames } from './frames.ts';
import { type Inbox, inboxRoutes } from './inbox.ts';
import type { LanguageStore } from './language.ts';
import type { LegacyHeaderSecrets } from './legacy-header-secrets.ts';
import type { Inspect } from './mcp-inspect.ts';
import { isSignInNeeded, type McpOAuth, signInNotice } from './mcp-oauth.ts';
import { handleMcp } from './mcp.ts';
import { memoryRoutes, type MemorySetup } from './memory/routes.ts';
import { scheduleRoutes, type Schedules } from './schedules.ts';
import { type SecretsKeychain, secretsKeychain } from './secrets.ts';
import { ledger, type LedgerDeps, ledgerRoutes } from './setting-ledger.ts';
import { type PluginServerRoutes, settingsRoutes } from './settings.ts';
import { type SetupRouteOptions, setupRoutes } from './setup.ts';
import { OTEL_RELAY_HEADER, OTEL_RELAY_PATH, type Traces } from './telemetry.ts';
import { panelTimingBody } from './timings.ts';
import { claudeHistoryFile, EvalFolder, evalRoutes, type SentenceSources } from './transcription-eval.ts';
import { dropWord, keepWord, renameWord, type VocabularyStore } from './vocabulary.ts';
import { type CommandCheck, commandCheckBody, commandChecker, commandToRun } from './voice-commands.ts';
import { wordsFor } from './words/index.ts';
import type { Works } from './work.ts';

export interface AppOptions {
  conversations: Conversations;
  frames: Frames;
  fields?: Fields;
  checkCommand?: CommandCheck;
  openCommand?: (action: OpenAction) => Promise<CliResult>;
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
  legacyHeaderSecrets?: LegacyHeaderSecrets;
  secrets?: SecretsKeychain;
  pluginServers?: PluginServerRoutes;
  oauth: McpOAuth;
  traces?: Traces | null;
  assistant?: AssistantNames;
  debug?: RestartPlace & { settings: DebugSettings; sentences?: SentenceSources };
  works?: Works;
  inbox?: Inbox;
  schedules?: Schedules;
}

const edgeCardSchema = z.object({ kind: z.enum(EDGE_CARD_KINDS), id: z.string().min(1).max(100) });
const base64 = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/);
const sentImageSchema = z.object({
  type: z.enum(IMAGE_TYPES),
  data: base64(MAX_IMAGE_BASE64),
  thumb: base64(MAX_THUMB_BASE64),
});
const messageBody = z
  .object({
    text: z.string().trim().max(20_000),
    key: z.string().min(1).max(200),
    voice: z.boolean().optional(),
    card: edgeCardSchema.nullable().optional(),
    pointer: z.object({ x: z.number().finite(), y: z.number().finite() }).nullable().optional().catch(null),
    images: z.array(sentImageSchema).max(MAX_IMAGES).optional(),
  })
  .refine((body) => body.text !== '' || (body.images?.length ?? 0) > 0);
const modelBody = z.object({ model: z.string().min(1).max(200).nullable() });
const effortBody = z.object({ effort: z.enum(EFFORTS).nullable() });
const answerBody = z.object({
  choice: z.string().min(1).max(200),
  values: z.record(z.string().min(1).max(100), z.string().max(MAX_FIELD_VALUE)).optional(),
});
const codeBody = z.object({ code: z.string().min(1).max(512) });
const MAX_FRAME_BODY = 256_000;
const MAX_FIELD_BODY = 2_000_000;
const MAX_APP_ANSWER = MAX_IMAGE_BASE64 + 64_000;
const MAX_TRACE_BODY = 4_000_000;

export function createApp(options: AppOptions): Hono {
  const { conversations, frames, clientToken, port } = options;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const origins = new Set(options.allowedOrigins);
  const appCalls = new AppBridge(conversations);
  const fields = options.fields ?? new Fields(conversations);
  const checkCommand =
    options.checkCommand ??
    commandChecker({
      readKey: () =>
        (options.secrets ?? secretsKeychain).read(
          commandModelKey(options.setup?.setup.commandModel() ?? DEFAULT_COMMAND_MODEL),
        ),
    });
  const openCommand = options.openCommand ?? macOpenCommand;
  const commands = () => options.setup?.setup.commands(options.language.language()) ?? [];
  const fieldsAllowed = () => {
    const policy = options.control?.policy ?? DEFAULT_POLICY;
    return policy.look === 'allow' && policy.rewrite === 'allow';
  };
  const frameFetch = new FrameFetch({
    frame: (conversationId, frameId) => frames.get(conversationId, frameId),
    ...(options.setup ? { reads: options.setup.setup.frameReads } : {}),
    action: (conversationId, request) => conversations.actionApart(conversationId, request),
    readSecret: (name) => (options.secrets ?? secretsKeychain).read(name),
    words: () => wordsFor(options.language.language()),
  });
  const { oauth } = options;
  oauth.listen((ended) => {
    conversations.broadcastAll({ type: 'extensions' });
    const notice = signInNotice(ended, wordsFor(options.language.language()));
    if (notice && ended.conversationId) {
      conversations.emitFromTool(ended.conversationId, () => ({ type: 'notice', ...notice }));
    }
  });
  const app = new Hono();

  app.use(async (c, next) => {
    const host = c.req.header('host');
    if (!host || !hosts.has(host)) return c.text('forbidden host', 403);
    const origin = c.req.header('origin');
    if (origin !== undefined && !origins.has(origin)) return c.text('forbidden origin', 403);
    await next();
  });

  app.get('/health', (c) => c.json({ ok: true, build: BUILD }));

  app.post('/mcp', (c) =>
    handleMcp(c.req.raw, {
      conversations,
      frames,
      appCalls,
      fields,
      vocabulary: options.vocabulary,
      extensions: options.extensions,
      oauth,
      skillsFolder: options.skillsFolder,
      legacyHeaderSecrets: options.legacyHeaderSecrets,
      secrets: options.secrets,
      control: options.control,
      debug: options.debug,
      language: options.language,
      ...(options.assistant ? { assistant: options.assistant } : {}),
      ...(options.always ? { always: options.always } : {}),
      ...(options.pluginServers ? { pluginServers: options.pluginServers } : {}),
      ...(options.setup ? { setup: options.setup } : {}),
      ...(options.works ? { works: options.works } : {}),
      ...(options.memory ? { memory: options.memory } : {}),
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

  app.get('/mcp-oauth/:name/headers', async (c) => {
    const token = bearerOf(c.req.header('authorization'));
    const known = token
      ? conversations.conversationForMcpToken(token) !== null || conversations.workForMcpToken(token) !== null
      : false;
    if (!known) return c.text('unauthorized', 401);
    const entry = options.extensions.extensions().mcpServers.find((each) => each.name === c.req.param('name'));
    if (!entry) return c.text('no such server', 404);
    if (!entry.signedInAt) return c.text('sign-in needed', 409);
    try {
      return c.json(await oauth.headers(entry));
    } catch (error) {
      if (isSignInNeeded(error)) return c.text('sign-in needed', 409);
      return c.text('headers failed', 502);
    }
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
      options.legacyHeaderSecrets,
      options.skillsFolder,
      options.secrets,
      oauth,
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

  for (const path of ['/settings', '/settings/*']) {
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
      await next();
    });
  }
  app.route(
    '/settings',
    ledgerRoutes({
      ledger: () => ledger(ledgerDeps(options)),
      words: () => wordsFor(options.language.language()),
      changed: (key) => conversations.broadcastAll({ type: 'setting', key }),
    }),
  );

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
    app.route('/debug', debugRoutes(settings, options.debug));
  }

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
        allowMethods: ['GET'],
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
  app.post('/conversations/:id/messages', async (c) => {
    const parsed = messageBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad message', 400);
    const { text, key, voice, card, pointer, images } = parsed.data;
    const control = options.control;
    const snapshot =
      pointer && control
        ? snapshotFor(
            { driver: control.driver, ownPids: control.ownPids, selection: fields.selection(c.req.param('id')) },
            pointer,
            control.policy.look,
          )
        : null;
    const result = await conversations.send(c.req.param('id'), text, key, {
      voice,
      card,
      pointer,
      snapshot,
      images,
    });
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

  app.post('/conversations/:id/app-calls/:callId', async (c) => {
    const parsed = appAnswerBody.safeParse(await boundedJson(c.req.raw, MAX_APP_ANSWER));
    if (!parsed.success) return c.text('bad answer', 400);
    const taken = appCalls.answer(c.req.param('id'), c.req.param('callId'), parsed.data);
    return taken ? c.body(null, 204) : c.text('no such call', 404);
  });

  app.post('/conversations/:id/field-calls/:callId', async (c) => {
    const parsed = fieldAnswerBody.safeParse(await boundedJson(c.req.raw, MAX_FIELD_BODY));
    if (!parsed.success) return c.text('bad answer', 400);
    const taken = fields.answer(c.req.param('id'), c.req.param('callId'), parsed.data);
    return taken ? c.body(null, 204) : c.text('no such call', 404);
  });

  app.post('/conversations/:id/voice-commands', async (c) => {
    const parsed = commandCheckBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.text('bad turn', 400);
    const listed = commands();
    const checked = await checkCommand({
      said: parsed.data.said,
      language: options.language.language(),
      commands: listed,
    });
    return c.json({ run: commandToRun(checked, listed) });
  });

  app.post('/conversations/:id/dictation/commands/:commandId/run', async (c) => {
    if (!fieldsAllowed()) return c.text('fields are not allowed', 403);
    const command = commands().find((each) => each.id === c.req.param('commandId'));
    if (!command) return c.text('no such command', 404);
    const { action } = command;
    if (!command.on || (action.kind !== 'url' && action.kind !== 'app')) return c.text('not a command to open', 409);
    const opened = await openCommand(action);
    if (opened.ok) return c.body(null, 204);
    const reason = action.kind === 'url' ? opened.message.replaceAll(action.url, '<url>') : opened.message;
    console.error(`[jarvis] dictation command ${command.id} (${action.kind}) did not open: ${opened.code} ${reason}`);
    return c.text(opened.message, 502);
  });

  app.get('/conversations/:id/frames/:frameId', (c) => {
    const frameId = c.req.param('frameId');
    const frame = FRAME_ID.test(frameId) ? frames.get(c.req.param('id'), frameId) : null;
    return frame === null ? c.text('no such frame', 404) : c.json({ title: frame.title, html: frame.html });
  });

  app.post('/conversations/:id/frames/:frameId/fetch', async (c) => {
    const frameId = c.req.param('frameId');
    if (!FRAME_ID.test(frameId)) return c.text('no such frame', 404);
    const parsed = frameFetchBody.safeParse(await boundedJson(c.req.raw, MAX_FRAME_BODY));
    if (!parsed.success) return c.text('bad request', 400);
    const fetched = await frameFetch.fetch(c.req.param('id'), frameId, parsed.data);
    return fetched === null ? c.text('no such frame', 404) : c.json(fetched);
  });

  app.get('/conversations/:id/past-actions', (c) => c.json({ actions: conversations.pastActions(c.req.param('id')) }));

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

function ledgerDeps(options: AppOptions): LedgerDeps {
  return {
    language: options.language,
    ...(options.assistant ? { assistant: options.assistant } : {}),
    ...(options.setup ? { setup: options.setup } : {}),
    ...(options.always ? { always: options.always } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
    ...(options.debug ? { debug: options.debug.settings } : {}),
  };
}
