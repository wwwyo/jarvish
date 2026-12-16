import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';

import { commandModelKey } from '../src/command-model.ts';
import { APP_ID } from '../src/desktop.ts';
import { Always } from './always.ts';
import { createApp } from './app.ts';
import { AssistantNames } from './assistant.ts';
import { BUILD } from './build.ts';
import { BUNDLED } from './bundled.ts';
import { ClaudeCodeHarness, skillsFolder } from './claude-code/harness.ts';
import { ClaudeSignIn } from './claude-code/sign-in.ts';
import { claudeModelLabel, ensureClientToken, ensureDir, readConfig } from './config.ts';
import { Control } from './control/control.ts';
import { CuaDriver, cuaEnv, cuaProgram } from './control/cua.ts';
import { macOpen, macQuit } from './control/open.ts';
import { readPolicy } from './control/policy.ts';
import { type ControlSetup, grantedOf } from './control/tools.ts';
import { Conversations } from './conversations.ts';
import { debugReadable, DebugSettings, ownCheckout, RestartWatch } from './debug.ts';
import { finishExtensionForm } from './extensions.ts';
import { Fields } from './field.ts';
import type { Harness } from './harness.ts';
import { Inbox } from './inbox.ts';
import { BASE_INSTRUCTIONS } from './instructions.ts';
import { jevReader } from './jev.ts';
import { Keychain } from './keychain.ts';
import { macLanguage } from './language.ts';
import { legacyHeaderSecrets } from './legacy-header-secrets.ts';
import { type MakeTransport, transportFor } from './mcp-client.ts';
import { inspectServer } from './mcp-inspect.ts';
import { McpOAuth } from './mcp-oauth.ts';
import { jarvisRules } from './mcp.ts';
import { MemoryLog } from './memory-log.ts';
import { Dreamer, keptMemoryDir } from './memory/dreamer.ts';
import { Memory } from './memory/memory.ts';
import { type OwnerServer, OwnerServers } from './owner-servers.ts';
import { claudePluginsDir, pluginMcpServers, Plugins, pluginServers } from './plugins.ts';
import { moveKeptHeaders, secretsKeychain } from './secrets.ts';
import { finishApiKey } from './setup-tools.ts';
import { askFolders, Setup } from './setup.ts';
import { placeShippedSkills } from './shipped-skills.ts';
import { Spaces } from './spaces.ts';
import { Store } from './store.ts';
import { traceConfig, Traces } from './telemetry.ts';
import { pluginServerEntry, ToolPermissions } from './tool-permissions.ts';
import { claudeHistoryFile } from './transcription-eval.ts';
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
await moveKeptHeaders(store, legacyHeaderSecrets, secretsKeychain);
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
rmSync(join(config.dataDir, 'control'), { recursive: true, force: true });
const driver = new CuaDriver(cuaProgram(), cuaEnv(join(config.dataDir, 'cua-driver'), APP_ID));
const control: ControlSetup = {
  driver,
  openUrl: macOpen,
  quitApp: macQuit,
  ownPids: appPids(),
  policy,
};
const pluginData = join(config.dataDir, 'plugin-data');
const owners = new OwnerServers({
  servers: (): OwnerServer[] => [
    ...store
      .extensions()
      .mcpServers.filter((entry) => entry.type === 'stdio' || entry.signedInAt || !oauth.needsSignIn(entry))
      .map((entry): OwnerServer => ({ kind: 'added', name: entry.name, label: entry.name, entry })),
    ...pluginDirs().flatMap((dir) => {
      const configs = pluginMcpServers(dir, pluginData);
      return pluginServers(dir).flatMap(({ name, plugin }): OwnerServer[] => {
        const config = configs[name];
        return config && typeof config === 'object'
          ? [{ kind: 'plugin', name, label: plugin, config: config as Record<string, unknown> }]
          : [];
      });
    }),
  ],
  transport: signedInTransport,
  callTimeoutMs: config.actionTimeoutMs + 60_000,
});
const jarvisControl = new Control({
  policy,
  permissions,
  rules: (token, role, tool, input) => jarvisRules({ conversations, fields, control })(token, role, tool, input),
});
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
        control: jarvisControl,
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
    control: jarvisControl,
    owners,
    openUrl: async (url) => (await macOpen(url)).ok,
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
  readAnswer: jevReader({ readKey: () => secretsKeychain.read(commandModelKey(setup.commandModel())) }),
  traces,
  memoryLog: new MemoryLog({
    write: ({ speaker, text, conversation }) =>
      memory.log({ kind: 'message', speaker, text, client: 'jarvis', conversation }),
    cleared: (conversation) => memory.log({ kind: 'cleared', conversation }),
  }),
  inbox,
  finishForm: async (after, typed, w) => {
    if (after.kind !== 'api-key') {
      return finishExtensionForm(
        { store, secrets: secretsKeychain, legacy: legacyHeaderSecrets, oauth },
        after,
        typed,
        w,
      );
    }
    return (await finishApiKey({ setup, keychain }, typed)) ? null : w.setup.apiKeyNotKept;
  },
});
const fields = new Fields(conversations);
const works = new Works({ host: conversations, events: () => store.workEvents() });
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
let closing = false;

const app = createApp({
  conversations,
  spaces,
  works,
  inbox,
  traces,
  clientToken,
  port: config.port,
  vocabulary: store,
  language: store,
  extensions: store,
  oauth,
  inspect: (entry) => inspectServer(entry, { transport: signedInTransport }),
  assistant: new AssistantNames(store),
  debug: {
    settings: debug,
    dataDir: config.dataDir,
    sentences: { jarvis: (limit) => store.ownerWords(limit), claudeHistory: claudeHistoryFile() },
  },
  skillsFolder: claudeCode ? skillsFolder(config.workDir) : undefined,
  signIn,
  allowedOrigins: config.allowedOrigins,
  control,
  passes: jarvisControl,
  fields,
  always,
  memory: { memory, dreamer },
  pluginServers: claudeCode
    ? {
        permissions,
        entry: (name) => {
          for (const dir of pluginDirs()) {
            const server = pluginMcpServers(dir, pluginData)[name];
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
        const checked = await driver.call('check_permissions', { prompt: false });
        const granted = checked.ok && !checked.isError ? grantedOf(checked.structured, 'accessibility') : null;
        return granted === null ? 'unknown' : granted ? 'granted' : 'missing';
      },
      guide: async () => {
        const checked = await driver.call('check_permissions', { prompt: true });
        return checked.ok && !checked.isError;
      },
      folders: process.platform === 'darwin' ? () => askFolders(homedir()) : undefined,
    },
  },
});

const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port }, () => {
  console.log(`Jarvis is listening on ${base}`);
  console.log(`Clients read their token from ${config.clientTokenPath}`);
  if (claudeCode) {
    console.log(
      `Claude Code works in ${config.workDir} with your own Claude Code login, and none of your own settings`,
    );
  }
  void works.resume();
});

async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  restartWatch.stop();
  dreamer.stop();
  server.close();
  await Promise.race([driver.close(), new Promise((done) => setTimeout(done, 5_000))]);
  signIn?.close();
  oauth.close();
  await owners.close();
  works.close();
  await conversations.close();
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function appPids(): number[] {
  const given = Number(process.env.JARVIS_APP_PID);
  if (Number.isSafeInteger(given) && given > 0) return [given];
  return BUNDLED ? [process.ppid] : [];
}
