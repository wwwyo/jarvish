// Signs Claude Code in to the owner's subscription from the terminal, for when the app cannot:
//   pnpm wrapper:login
// Jarvis uses the owner's own Claude Code login, so this is the same as `claude auth login`. The desktop app does
// this itself.
import { spawn } from 'node:child_process';
import { signInEnv } from './claude-code/sign-in.ts';
import { readConfig } from './config.ts';

const config = readConfig();

console.log('Signing in your Claude Code, which Jarvis uses too.');
const child = spawn(config.claudeBin, ['auth', 'login', '--claudeai'], {
  env: signInEnv(),
  stdio: 'inherit',
});
child.on('error', (error) => {
  console.error(`Could not start ${config.claudeBin}: ${error.message}. Is Claude Code installed?`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));
