// Starts Jarvis on the owner's Mac: the conversation API on 127.0.0.1, with Claude Code (or Pi) as the harness.
//   bun run wrapper
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';

import { Always } from './always.ts';
import { createApp } from './app.ts';
import { AssistantNames } from './assistant.ts';
import { BUILD } from './build.ts';
import { scriptRuntime } from './bundled.ts';
import { ClaudeCodeHarness, skillsFolder } from './claude-code/harness.ts';
import { ClaudeSignIn } from './claude-code/sign-in.ts';
import { claudeModelLabel, ensureClientToken, ensureDir, readConfig } from './config.ts';
import { browserProgram, type Cli, desktopProgram, programCli, resetStateDir } from './control/cli.ts';
import { macOpen } from './control/open.ts';
import { readPolicy } from './control/policy.ts';
import type { ControlSetup } from './control/tools.ts';
import { Conversations } from './conversations.ts';
import { DebugSettings, ownCheckout, RestartWatch } from './debug.ts';
import type { Harness } from './harness.ts';
import { BASE_INSTRUCTIONS } from './instructions.ts';
import { jevReader } from './jev.ts';
import { Keychain } from './keychain.ts';
import { macLanguage } from './language.ts';
import { mcpSecrets } from './mcp-secrets.ts';
import { MemoryLog } from './memory-log.ts';
import { claudePluginsDir, pluginMcpServers, Plugins } from './plugins.ts';
import { askFolders, Setup } from './setup.ts';
import { placeShippedSkills } from './shipped-skills.ts';
import { Store } from './store.ts';
import { traceConfig, Traces } from './telemetry.ts';
import { pluginServerEntry, ToolPermissions } from './tool-permissions.ts';
import { claudeHistoryFile } from './transcription-eval.ts';
import { moveKeptHeaders, variableSecrets } from './variables.ts';

const config = readConfig();
ensureDir(config.dataDir);
const clientToken = ensureClientToken(config.clientTokenPath);
const base = `http://127.0.0.1:${config.port}`;

// Until the owner picks a language, Jarvis speaks the Mac's.
const store = new Store(join(config.dataDir, 'jarvis.sqlite'), { defaultLanguage: await macLanguage() });
// The skills Jarvis ships (ui-sdk and the jarvis- ones) go in with the owner's own, listed in the settings window and theirs to remove.
placeShippedSkills(store);
// Header values typed before variables existed become variables, once (variables.ts). No value is logged.
await moveKeptHeaders(store, mcpSecrets, variableSecrets);
// SOUL.md (made in the data folder on the first start) and the list of what Jarvis always loads.
const always = new Always({ dataDir: config.dataDir, servers: () => store.extensions().mcpServers });
// What the owner chose in the first-run steps and the settings window: how Claude Code signs in. The API key, when
// they keep one, is only in the macOS Keychain.
const keychain = new Keychain();
const setup = new Setup(store, {
  permissionMode: config.claudePermissionMode,
  keyKept: () => keychain.presence(),
});
// The Claude Code plugins picked in the setup: those Jarvis offers, fetched into the data folder, and the owner's
// own Claude Code's that they carry over (read from where it keeps them, never changed). One whose fetch failed
// is tried again now.
const plugins = new Plugins({
  store,
  folder: join(config.dataDir, 'plugins'),
  pluginData: join(config.dataDir, 'plugin-data'),
  claudePluginsDir: claudePluginsDir(),
  harness: config.harness,
});
if (config.harness === 'claude-code') void plugins.installMissing();
// Which MCP tools run without a card: an added server's kept on its entry, a plugin's here (the memory plugin's run
// without one until the owner says otherwise).
const pluginDirs = () => [...new Set([...config.pluginDirs, ...plugins.dirs(), ...store.extensions().plugins])];
const permissions = new ToolPermissions({
  extensions: store,
  settings: store,
  pluginDirs,
  quietDirs: () => plugins.quietDirs(),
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
        askTimeoutMs: config.askTimeoutMs,
        permissionMode: config.claudePermissionMode,
        setup,
        extensions: store,
        permissions,
        // A page an MCP server asks the owner to open (a sign-in), only after their yes on the card.
        openUrl: async (url) => (await macOpen(url)).ok,
      })
    : null;
const harness: Harness = claudeCode ?? (await startPi());
const signIn = claudeCode
  ? new ClaudeSignIn({ claudeBin: config.claudeBin, workDir: config.workDir, language: () => store.language() })
  : undefined;

/** Pi and its model catalog are loaded only when Pi is the harness. */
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
  // Only where the key comes from is printed (the variable's name), never the key.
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
    askTimeoutMs: config.askTimeoutMs,
    extensions: store,
  });
}
// Each turn's trace goes to the OpenTelemetry collector the owner set with the OTEL_* variables (telemetry.ts).
const traceTo = traceConfig(process.env, BUILD ?? undefined);
const traces = traceTo ? new Traces(traceTo) : null;
if (traces) console.error(`[jarvis] sending each turn's trace to ${traces.origin}`);
const conversations = new Conversations({
  store,
  harness,
  mcpUrl: `${base}/mcp`,
  askTimeoutMs: config.askTimeoutMs,
  readAnswer: config.typesafeApiKey ? jevReader({ apiKey: config.typesafeApiKey }) : undefined,
  traces,
  // What the owner says and what Jarvis answers, in the memory's raw log while the memory plugin is on.
  memoryLog: new MemoryLog({ program: () => plugins.memoryLogProgram() }),
  idleMinutes: () => setup.idleMinutes(),
});
// Debug mode: off until the owner switches it on in the settings window; a switch reaches each conversation's
// tools from its next message. How a restart it started ended is told once, here or in the app that comes up.
const debug = new DebugSettings(store, { defaultRepo: ownCheckout(), changed: () => conversations.refreshTools() });
const restartWatch = new RestartWatch({
  dataDir: config.dataDir,
  notice: (conversationId, kind, message) =>
    conversations.emitFromTool(conversationId, () => ({ type: 'notice', kind, message })),
  words: () => conversations.words(),
});
restartWatch.start();
// The desktop and browser CLIs keep their state (snapshot refs, the browser's socket) here, emptied at start
// and stop. No traces or logs are written: agent-desktop writes one only when asked.
const controlDir = join(config.dataDir, 'control');
const browserCommand = browserProgram();
const browserEnv = { AGENT_BROWSER_SOCKET_DIR: join(controlDir, 'browser'), AGENT_BROWSER_NO_VERSION_CHECK: '1' };
// By default Jarvis starts a Chrome of its own whose profile is kept in the data folder (owner-only), so a site
// the owner signs in to there once stays signed in. With JARVIS_BROWSER=own it attaches to the owner's Chrome
// instead (Chrome asks the owner once) and works in a tab of its own, never the owner's tabs; the attachment
// lets go ten minutes after Jarvis's last step.
const browserProfile = join(config.dataDir, 'browser-profile');
if (config.browser === 'separate') ensureDir(browserProfile);
const browserFlags =
  config.browser === 'own'
    ? ['--session', 'jarvis', '--json', '--auto-connect', '--pin-tab', '--idle-timeout', '10m']
    : ['--session', 'jarvis', '--json', '--profile', browserProfile];
// When the wrapper stops, no new browser step starts; those still running get a short wait, then are stopped,
// and only then is the browser let go, so a late step cannot leave a tab or a session behind.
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
  // A read that hangs (an app that does not answer the accessibility API) gives up after 30 s, so a turn never
  // waits long on it.
  desktop: programCli(desktopProgram(), { AGENT_DESKTOP_HOME: join(controlDir, 'desktop') }, { timeoutMs: 30_000 }),
  browser,
  browserMode: config.browser,
  openUrl: macOpen,
  policy: readPolicy(join(config.dataDir, 'control-policy.json')),
};
// Starting and stopping never wait long on a browser that does not answer.
const browserNow = programCli(browserCommand, browserEnv, { flags: browserFlags, timeoutMs: 5_000 });
/**
 * Jarvis's tab in the owner's Chrome is closed, never the owner's Chrome; its own Chrome is closed whole. Only
 * when a browser session is there: asking with none would start one and attach to the owner's Chrome.
 */
const letGoOfBrowser = async () => {
  const sockets = browserEnv.AGENT_BROWSER_SOCKET_DIR;
  if (!existsSync(sockets) || readdirSync(sockets).length === 0) return;
  await browserNow(config.browser === 'own' ? ['tab', 'close'] : ['close']);
};
// A browser left by a wrapper that did not stop cleanly is let go before its socket is removed.
await letGoOfBrowser();
resetStateDir(controlDir);

const app = createApp({
  conversations,
  traces,
  clientToken,
  port: config.port,
  vocabulary: store,
  language: store,
  extensions: store,
  assistant: new AssistantNames(store),
  debug: {
    settings: debug,
    dataDir: config.dataDir,
    sentences: { jarvis: (limit) => store.ownerWords(limit), claudeHistory: claudeHistoryFile() },
  },
  // Pi reads skills from the store, so only Claude Code's folder can hold the owner's own.
  skillsFolder: claudeCode ? skillsFolder(config.workDir) : undefined,
  signIn,
  allowedOrigins: config.allowedOrigins,
  control,
  always,
  pluginServers: claudeCode
    ? {
        permissions,
        entry: (name) => {
          for (const dir of pluginDirs()) {
            const runtime = plugins.ownDirs().includes(dir) ? scriptRuntime() : undefined;
            const server = pluginMcpServers(dir, join(config.dataDir, 'plugin-data'), runtime)[name];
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
      // Read and guided to only: the owner switches Jarvis on in System Settings themselves.
      accessibility: async () => {
        const checked = await control.desktop(['permissions']);
        if (!checked.ok) return 'unknown';
        const entry = (checked.data as Record<string, { state?: unknown }> | null)?.accessibility;
        return entry?.state === 'granted' ? 'granted' : entry?.state ? 'missing' : 'unknown';
      },
      guide: async () => (await control.desktop(['permissions', '--guide'])).ok,
      // Only on a Mac, where reading these folders is what makes macOS ask for them.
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
});

async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  restartWatch.stop();
  server.close();
  await Promise.race([Promise.allSettled(browserSteps), new Promise((done) => setTimeout(done, 5_000))]);
  stopBrowserSteps.abort();
  await Promise.allSettled(browserSteps);
  await letGoOfBrowser();
  signIn?.close();
  await conversations.close();
  resetStateDir(controlDir);
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
