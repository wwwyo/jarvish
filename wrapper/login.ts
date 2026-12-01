// Signs Jarvis's own Claude Code in to the owner's subscription, once, in the terminal:
//   pnpm wrapper:login
// It opens the ordinary Claude Code in Jarvis's config folder. Sign in when it asks, then type /exit.
import { spawn } from 'node:child_process';
import { ensureDir, readConfig } from './config.ts';

const config = readConfig();
ensureDir(config.claudeConfigDir);
ensureDir(config.workDir);

const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: config.claudeConfigDir };
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDECODE'])
  delete env[key];

console.log(`Opening Claude Code with Jarvis's own settings (${config.claudeConfigDir}).`);
console.log('Sign in with your Claude subscription when it asks, then type /exit.');
const child = spawn(config.claudeBin, [], { cwd: config.workDir, env, stdio: 'inherit' });
child.on('error', (error) => {
  console.error(`Could not start ${config.claudeBin}: ${error.message}. Is Claude Code installed?`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));
