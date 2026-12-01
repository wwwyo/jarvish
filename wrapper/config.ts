// Where the wrapper keeps things and how it is reached, from environment variables with Mac defaults.
// Nothing here is a secret except the client token, which is made once and kept in a file only the owner
// can read; its value is never printed.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface WrapperConfig {
  port: number;
  dataDir: string;
  /** Jarvis's own Claude Code folder (CLAUDE_CONFIG_DIR). */
  claudeConfigDir: string;
  claudeBin: string;
  claudeModel: string | undefined;
  pluginDirs: string[];
  workDir: string;
  askTimeoutMs: number;
  /** Claude Code's permission mode (JARVIS_CLAUDE_PERMISSION_MODE). */
  claudePermissionMode: 'default' | 'auto' | 'acceptEdits';
  /** Set when TYPESAFE_API_KEY is: Jev reads answers the plain word lists cannot. The value is never printed. */
  typesafeApiKey: string | undefined;
  allowedOrigins: string[];
  clientTokenPath: string;
  /**
   * Which Chrome Jarvis works pages in (JARVIS_BROWSER): `own`, the owner's everyday Chrome with its sign-ins,
   * in a tab of Jarvis's own; or `separate`, a Chrome with an empty profile that Jarvis starts and closes.
   */
  browser: 'own' | 'separate';
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): WrapperConfig {
  const port = Number(env.JARVIS_PORT ?? 8790);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535)
    throw new Error(`JARVIS_PORT is not a port: ${env.JARVIS_PORT}`);
  const dataDir =
    env.JARVIS_DATA_DIR ??
    (process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Jarvis')
      : join(homedir(), '.local', 'share', 'jarvis'));
  const askSeconds = Number(env.JARVIS_ASK_TIMEOUT_SECONDS ?? 120);
  const mode = env.JARVIS_CLAUDE_PERMISSION_MODE ?? 'default';
  if (mode !== 'default' && mode !== 'auto' && mode !== 'acceptEdits') {
    throw new Error(`JARVIS_CLAUDE_PERMISSION_MODE must be default, auto or acceptEdits: ${mode}`);
  }
  const browser = env.JARVIS_BROWSER ?? 'own';
  if (browser !== 'own' && browser !== 'separate') {
    throw new Error(`JARVIS_BROWSER must be own or separate: ${browser}`);
  }
  return {
    port,
    dataDir,
    claudeConfigDir: env.JARVIS_CLAUDE_CONFIG_DIR ?? join(dataDir, 'claude'),
    claudeBin: env.JARVIS_CLAUDE_BIN ?? 'claude',
    claudeModel: env.JARVIS_CLAUDE_MODEL || undefined,
    pluginDirs: (env.JARVIS_PLUGIN_DIRS ?? '').split(':').filter(Boolean),
    workDir: env.JARVIS_WORKDIR ?? join(homedir(), 'Jarvis'),
    askTimeoutMs: (Number.isFinite(askSeconds) && askSeconds > 0 ? askSeconds : 120) * 1000,
    claudePermissionMode: mode,
    typesafeApiKey: env.TYPESAFE_API_KEY || undefined,
    allowedOrigins: [
      // The desktop app's page (macOS / Windows).
      'tauri://localhost',
      'http://tauri.localhost',
      ...(env.JARVIS_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
    ],
    clientTokenPath: join(dataDir, 'client-token'),
    browser,
  };
}

/** The token clients send. Made on first start and kept with owner-only permissions. */
export function ensureClientToken(path: string): string {
  if (existsSync(path)) {
    chmodSync(path, 0o600);
    const token = readFileSync(path, 'utf8').trim();
    if (token) return token;
  }
  const token = randomBytes(32).toString('base64url');
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  return token;
}

export function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}
