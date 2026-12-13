import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';

import { Always } from './always.ts';
import { createApp } from './app.ts';
import { AssistantNames } from './assistant.ts';
import { BUILD } from './build.ts';
import { ClaudeCodeHarness, skillsFolder } from './claude-code/harness.ts';
import { ClaudeSignIn } from './claude-code/sign-in.ts';
import { claudeModelLabel, ensureClientToken, ensureDir, readConfig } from './config.ts';
import { installedApps } from './control/apps.ts';
import { browserProgram, type Cli, desktopProgram, programCli, resetStateDir } from './control/cli.ts';
import { macOpen } from './control/open.ts';
import { readPolicy } from './control/policy.ts';
import type { ControlSetup } from './control/tools.ts';
import { Conversations } from './conversations.ts';
import { debugReadable, DebugSettings, ownCheckout, RestartWatch } from './debug.ts';
import { Dictation } from './dictation.ts';
import { finishExtensionForm } from './extensions.ts';
import type { Harness } from './harness.ts';
import { Inbox } from './inbox.ts';
import { BASE_INSTRUCTIONS } from './instructions.ts';
import { jevReader } from './jev.ts';
import { Keychain } from './keychain.ts';
import { macLanguage } from './language.ts';
import { type MakeTransport, transportFor } from './mcp-client.ts';
import { inspectServer } from './mcp-inspect.ts';
import { McpOAuth } from './mcp-oauth.ts';
import { mcpSecrets } from './mcp-secrets.ts';
import { MemoryLog } from './memory-log.ts';
import { Dreamer, keptMemoryDir } from './memory/dreamer.ts';
import { Memory } from './memory/memory.ts';
import { claudePluginsDir, pluginMcpServers, Plugins } from './plugins.ts';
import { scheduledReport, scheduledTask, Schedules } from './schedules.ts';
import { finishApiKey } from './setup-tools.ts';
import { askFolders, Setup } from './setup.ts';
import { placeShippedSkills } from './shipped-skills.ts';
import { Spaces } from './spaces.ts';
import { Store } from './store.ts';
import { traceConfig, Traces } from './telemetry.ts';
import { pluginServerEntry, ToolPermissions } from './tool-permissions.ts';
import { claudeHistoryFile } from './transcription-eval.ts';
import { moveKeptHeaders, variableSecrets } from './variables.ts';
import { wordsFor } from './words/index.ts';
import { Works } from './work.ts';

const MAIN = 'main';
const RECENT_CONVERSATIONS = 3;

const config = readConfig();
const policy = readPolicy(join(config.dataDir, 'control-policy.json'));
ensureDir(config.dataDir);
const clientToken = ensureClientToken(config.clientTokenPath);
const base = `http://127.0.0.1:${config.port}`;

const store = new Store(join(config.dataDir, 'jarvis.sqlite'), { defaultLanguage: await macLanguage() });
placeShippedSkills(store);
await moveKeptHeaders(store, mcpSecrets, variableSecrets);
const memory = openMemory();

function openMemory(): Memory {
  const kept = keptMemoryDir(store);
  if (kept) {
    try {
      return new Memory(kept);
    } catch (error) {
      console.error(
        `[jarvis] memory: cannot open ${kept}, so ${config.memoryDir} is used: ${(error as Error).message}`,
      );
    }
  }
  return new Memory(config.memoryDir);
}
const oauth = new McpOAuth({
  store,
  open: async (url) => (await macOpen(url)).ok,
  words: () => wordsFor(store.language()),
});
void Promise.all(store.extensions().mcpServers.map((entry) => oauth.probe(entry)));
const signedInTransport: MakeTransport = (entry, env) => transportFor(entry, env, { fetch: oauth.fetchFor(entry) });
const always = new Always({
  dataDir: config.dataDir,
  transport: signedInTransport,
  servers: () => store.extensions().mcpServers,
  memory: () => memory.note('MEMORY.md'),
  recent: (conversationId) => memory.recentConversations(conversationId, RECENT_CONVERSATIONS),
});
const keychain = new Keychain();
const setup = new Setup(store, {
  permissionMode: config.claudePermissionMode,
  keyKept: () => keychain.presence(),
});
const plugins = new Plugins({ store, claudePluginsDir: claudePluginsDir(), harness: config.harness });
const pluginDirs = () => [...new Set([...config.pluginDirs, ...plugins.dirs(), ...store.extensions().plugins])];
const permissions = new ToolPermissions({ extensions: store, settings: store, pluginDirs });
const claudeCode =
  config.harness === 'claude-code'
    ? new ClaudeCodeHarness({
        claudeBin: config.claudeBin,
        dataDir: config.dataDir,
        workDir: config.workDir,
        instructions: BASE_INSTRUCTIONS,
        always,
        model: config.claudeModel,
        models: config.claudeModels.map((id) => ({ id, label: claudeModelLabel(id) })),
        pluginDirs: config.pluginDirs,
        plugins,
        actionTimeoutMs: config.actionTimeoutMs,
        permissionMode: config.claudePermissionMode,
        setup,
        readable: () => debugReadable(debug, config.dataDir),
        extensions: store,
        signIn: oauth,
        permissions,
        openUrl: async (url) => (await macOpen(url)).ok,
      })
    : null;
const harness: Harness = claudeCode ?? (await startPi());
const signIn = claudeCode
  ? new ClaudeSignIn({ claudeBin: config.claudeBin, workDir: config.workDir, language: () => store.language() })
  : undefined;

async function startPi(): Promise<Harness> {
  const piModel = config.piModel;
  if (!piModel) throw new Error('JARVIS_PI_MODEL is not set');
  const [{ builtinModels }, { PiHarness, piModelId }] = await Promise.all([
    import('@earendil-works/pi-ai/providers/all'),
    import('./pi/harness.ts'),
  ]);
  const models = builtinModels();
  const model = models.getModel(piModel.provider, piModel.id);
  if (!model) throw new Error(`JARVIS_PI_MODEL names a model Pi does not know: ${piModel.provider}/${piModel.id}`);
  const auth = await models.getAuth(model).catch(() => undefined);
  console.log(
    auth
      ? `Pi answers with ${piModel.provider}/${piModel.id} (key from ${auth.source})`
      : `Pi answers with ${piModel.provider}/${piModel.id}, but no key for ${piModel.provider} was found`,
  );
  const choices = config.piModels.map(({ provider, id }) => {
    const choice = models.getModel(provider, id);
    if (!choice) throw new Error(`JARVIS_PI_MODELS names a model Pi does not know: ${provider}/${id}`);
    return { id: piModelId(choice), label: choice.name, model: choice };
  });
  return new PiHarness({
    models,
    model,
    choices,
    thinkingLevel: config.piThinking,
    instructions: BASE_INSTRUCTIONS,
    always,
    transcripts: store,
    actionTimeoutMs: config.actionTimeoutMs,
    extensions: store,
    transport: signedInTransport,
  });
}
const inbox = new Inbox({ store, changed: () => conversations.broadcastAll({ type: 'inbox' }) });
const traceTo = traceConfig(process.env, BUILD ?? undefined);
const traces = traceTo ? new Traces(traceTo) : null;
if (traces) console.error(`[jarvis] sending each turn's trace to ${traces.origin}`);
const spaces = new Spaces(store, (change) => conversations.broadcastAll({ type: 'space-changed', ...change }));
const conversations = new Conversations({
  readsFrames: policy.panel !== 'deny',
  store,
  spaces,
  harness,
  mcpUrl: `${base}/mcp`,
  actionTimeoutMs: config.actionTimeoutMs,
  readAnswer: config.typesafeApiKey ? jevReader({ apiKey: config.typesafeApiKey }) : undefined,
  traces,
  memoryLog: new MemoryLog({
    write: ({ speaker, text, conversation }) =>
      memory.log({ kind: 'message', speaker, text, client: 'jarvis', conversation }),
    cleared: (conversation) => memory.log({ kind: 'cleared', conversation }),
  }),
  idleMinutes: () => setup.idleMinutes(),
  inbox,
  finishForm: async (after, typed, w) => {
    if (after.kind !== 'api-key') {
      return finishExtensionForm({ store, variables: variableSecrets, secrets: mcpSecrets, oauth }, after, typed, w);
    }
    return (await finishApiKey({ setup, keychain }, typed)) ? null : w.setup.apiKeyNotKept;
  },
});
const works = new Works({
  harness,
  host: conversations,
  events: () => store.workEvents(),
  mcpUrl: `${base}/mcp`,
  model: claudeCode ? config.workModel : null,
  language: () => store.language(),
  scheduled: (_conversationId, work) =>
    inbox.put({
      kind: 'report',
      key: `schedule:${work.schedule}`,
      title: work.title,
      body: scheduledReport(work, wordsFor(store.language()).scheduled),
    }),
});
const schedules = new Schedules({
  store,
  run: (schedule, due, now) =>
    void works.start(MAIN, schedule.name, scheduledTask(schedule, due, now), { schedule: schedule.id }),
});
const dreamer = new Dreamer({
  memory,
  store,
  judge: harness.judge ? (request) => (harness.judge as NonNullable<Harness['judge']>)(request) : undefined,
  track: (job) => {
    const words = wordsFor(store.language()).memoryWork;
    const title = job.kind === 'import' ? words.importing(job.origin) : words.dreaming;
    const conversationId = job.kind === 'import' ? (job.conversationId ?? MAIN) : MAIN;
    return works.track(conversationId, { kind: job.kind, title, task: job.task, total: job.total, stop: job.stop });
  },
});
dreamer.start();
const debug = new DebugSettings(store, { defaultRepo: ownCheckout(), changed: () => conversations.refreshTools() });
const restartWatch = new RestartWatch({
  dataDir: config.dataDir,
  notice: (conversationId, kind, message) =>
    conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
  words: () => conversations.words(),
});
restartWatch.start();
const controlDir = join(config.dataDir, 'control');
const browserCommand = browserProgram();
const browserEnv = { AGENT_BROWSER_SOCKET_DIR: join(controlDir, 'browser'), AGENT_BROWSER_NO_VERSION_CHECK: '1' };
const browserProfile = join(config.dataDir, 'browser-profile');
if (config.browser === 'separate') ensureDir(browserProfile);
const browserFlags =
  config.browser === 'own'
    ? ['--session', 'jarvis', '--json', '--auto-connect', '--pin-tab', '--idle-timeout', '10m']
    : ['--session', 'jarvis', '--json', '--profile', browserProfile];
let closing = false;
const browserSteps = new Set<Promise<unknown>>();
const stopBrowserSteps = new AbortController();
const browserCli = programCli(browserCommand, browserEnv, { flags: browserFlags, signal: stopBrowserSteps.signal });
const browser: Cli = (args) => {
  if (closing) return Promise.resolve({ ok: false, code: 'CLOSING', message: 'Jarvis is stopping.' });
  const step = browserCli(args);
  browserSteps.add(step);
  void step.finally(() => browserSteps.delete(step));
  return step;
};
const control: ControlSetup = {
  desktop: programCli(desktopProgram(), { AGENT_DESKTOP_HOME: join(controlDir, 'desktop') }, { timeoutMs: 30_000 }),
  browser,
  browserMode: config.browser,
  openUrl: macOpen,
  installedApps,
  policy,
};
const browserNow = programCli(browserCommand, browserEnv, { flags: browserFlags, timeoutMs: 5_000 });
// oxlint-disable-next-line jarvish/no-comments
/**
 * Jarvis's tab in the owner's Chrome is closed, never the owner's Chrome; its own Chrome is closed whole. Only
 * when a browser session is there: asking with none would start one and attach to the owner's Chrome.
 */
const letGoOfBrowser = async () => {
  const sockets = browserEnv.AGENT_BROWSER_SOCKET_DIR;
  if (!existsSync(sockets) || readdirSync(sockets).length === 0) return;
  await browserNow(config.browser === 'own' ? ['tab', 'close'] : ['close']);
};
await letGoOfBrowser();
resetStateDir(controlDir);

const app = createApp({
  conversations,
  spaces,
  works,
  inbox,
  schedules,
  traces,
  clientToken,
  port: config.port,
  vocabulary: store,
  language: store,
  extensions: store,
  oauth,
  inspect: (entry) => inspectServer(entry, { transport: signedInTransport }),
  assistant: new AssistantNames(store),
  dictation: new Dictation({
    complete: (system, prompt, signal) => harness.tidy?.({ system, prompt, signal }) ?? Promise.resolve(null),
    warm: (system) => harness.warmTidy?.(system),
    vocabulary: () => store.words(),
  }),
  debug: {
    settings: debug,
    dataDir: config.dataDir,
    sentences: { jarvis: (limit) => store.ownerWords(limit), claudeHistory: claudeHistoryFile() },
  },
  skillsFolder: claudeCode ? skillsFolder(config.workDir) : undefined,
  signIn,
  allowedOrigins: config.allowedOrigins,
  control,
  always,
  memory: { memory, dreamer },
  pluginServers: claudeCode
    ? {
        permissions,
        entry: (name) => {
          for (const dir of pluginDirs()) {
            const server = pluginMcpServers(dir, join(config.dataDir, 'plugin-data'))[name];
            if (server) return pluginServerEntry(name, server);
          }
          return null;
        },
      }
    : undefined,
  setup: {
    setup,
    keychain,
    harness: harness.name,
    plugins,
    mac: {
      accessibility: async () => {
        const checked = await control.desktop(['permissions']);
        if (!checked.ok) return 'unknown';
        const entry = (checked.data as Record<string, { state?: unknown }> | null)?.accessibility;
        return entry?.state === 'granted' ? 'granted' : entry?.state ? 'missing' : 'unknown';
      },
      guide: async () => (await control.desktop(['permissions', '--guide'])).ok,
      folders: process.platform === 'darwin' ? () => askFolders(homedir()) : undefined,
    },
  },
});

const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port }, () => {
  console.log(`Jarvis is listening on ${base}`);
  console.log(`Clients read their token from ${config.clientTokenPath}`);
  console.log(config.typesafeApiKey ? 'Unclear answers are read with Jev' : 'Jev is off (no TYPESAFE_API_KEY)');
  if (claudeCode) {
    console.log(
      `Claude Code works in ${config.workDir} with your own Claude Code login, and none of your own settings`,
    );
  }
  void works.resume().finally(() => schedules.start());
});

async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  restartWatch.stop();
  schedules.stop();
  dreamer.stop();
  server.close();
  await Promise.race([Promise.allSettled(browserSteps), new Promise((done) => setTimeout(done, 5_000))]);
  stopBrowserSteps.abort();
  await Promise.allSettled(browserSteps);
  await letGoOfBrowser();
  signIn?.close();
  oauth.close();
  await works.close();
  await conversations.close();
  resetStateDir(controlDir);
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
