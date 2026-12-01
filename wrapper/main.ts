// Starts Jarvis on the owner's Mac: the conversation API on 127.0.0.1, with Claude Code as the harness.
//   pnpm wrapper
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { ClaudeCodeHarness } from './claude-code/harness.ts';
import { ensureClientToken, ensureDir, readConfig } from './config.ts';
import { nodeCli, packageScript, resetStateDir } from './control/cli.ts';
import { macOpen } from './control/open.ts';
import { readPolicy } from './control/policy.ts';
import type { ControlSetup } from './control/tools.ts';
import { Conversations } from './conversations.ts';
import { BASE_INSTRUCTIONS } from './instructions.ts';
import { jevReader } from './jev.ts';
import { Store } from './store.ts';

const config = readConfig();
ensureDir(config.dataDir);
const clientToken = ensureClientToken(config.clientTokenPath);
const base = `http://127.0.0.1:${config.port}`;

const harness = new ClaudeCodeHarness({
  claudeBin: config.claudeBin,
  configDir: config.claudeConfigDir,
  dataDir: config.dataDir,
  workDir: config.workDir,
  hookUrl: `${base}/hooks`,
  instructions: BASE_INSTRUCTIONS,
  model: config.claudeModel,
  pluginDirs: config.pluginDirs,
  askTimeoutMs: config.askTimeoutMs,
  permissionMode: config.claudePermissionMode,
});
const store = new Store(join(config.dataDir, 'jarvis.sqlite'));
const conversations = new Conversations({
  store,
  harness,
  mcpUrl: `${base}/mcp`,
  askTimeoutMs: config.askTimeoutMs,
  readAnswer: config.typesafeApiKey ? jevReader({ apiKey: config.typesafeApiKey }) : undefined,
});
// The desktop and browser CLIs keep their state (snapshot refs, the browser's socket) here, emptied at start
// and stop. No traces or logs are written: agent-desktop writes one only when asked.
const controlDir = join(config.dataDir, 'control');
const control: ControlSetup = {
  desktop: nodeCli(packageScript('agent-desktop', 'bin/agent-desktop'), {
    AGENT_DESKTOP_HOME: join(controlDir, 'desktop'),
  }),
  browser: nodeCli(
    packageScript('agent-browser', 'bin/agent-browser.js'),
    { AGENT_BROWSER_SOCKET_DIR: join(controlDir, 'browser'), AGENT_BROWSER_NO_VERSION_CHECK: '1' },
    { flags: ['--session', 'jarvis', '--json'] },
  ),
  openUrl: macOpen,
  policy: readPolicy(join(config.dataDir, 'control-policy.json')),
};
// A browser left open by a wrapper that did not stop cleanly is closed before its socket is removed.
await control.browser(['close']);
resetStateDir(controlDir);

const app = createApp({
  conversations,
  clientToken,
  port: config.port,
  allowedOrigins: config.allowedOrigins,
  hooks: harness.handleHook,
  control,
});

const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port }, () => {
  console.log(`Jarvis is listening on ${base}`);
  console.log(`Clients read their token from ${config.clientTokenPath}`);
  console.log(config.typesafeApiKey ? 'Unclear answers are read with Jev' : 'Jev is off (no TYPESAFE_API_KEY)');
  console.log(`Claude Code works in ${config.workDir} with its own settings in ${config.claudeConfigDir}`);
});

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  server.close();
  await control.browser(['close']);
  await conversations.close();
  resetStateDir(controlDir);
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
