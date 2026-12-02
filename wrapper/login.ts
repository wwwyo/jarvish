// Signs Claude Code in to the owner's subscription from the terminal, for when the app cannot:
//   pnpm wrapper:login
// Jarvis uses the owner's own Claude Code login, so this is the same as `claude auth login`; with
// JARVIS_CLAUDE_CONFIG_DIR set, it signs in Jarvis's own folder instead. The desktop app does this itself.
import { spawn } from 'node:child_process';
import { signInEnv } from './claude-code/sign-in.ts';
import { ensureDir, readConfig } from './config.ts';

const config = readConfig();
if (config.claudeConfigDir) ensureDir(config.claudeConfigDir);

console.log(
  config.claudeConfigDir
    ? `Signing in Jarvis's own Claude Code folder (${config.claudeConfigDir}).`
    : 'Signing in your Claude Code, which Jarvis uses too.',
);
const child = spawn(config.claudeBin, ['auth', 'login', '--claudeai'], {
  env: signInEnv(config.claudeConfigDir),
  stdio: 'inherit',
});
child.on('error', (error) => {
  console.error(`Could not start ${config.claudeBin}: ${error.message}. Is Claude Code installed?`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));
