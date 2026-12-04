// Where the wrapper keeps things and how it is reached, from environment variables with Mac defaults.
// Nothing here is a secret except the client token, which is made once and kept in a file only the owner
// can read; its value is never printed.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { isPermissionMode, type PermissionMode } from '../src/permission-mode.ts';
import { claudeProgram } from './claude-code/program.ts';

export interface WrapperConfig {
  port: number;
  dataDir: string;
  /** The Claude Code program (JARVIS_CLAUDE_BIN, else the one the Agent SDK ships for this machine). */
  claudeBin: string;
  claudeModel: string | undefined;
  /** The Claude models the owner can switch to on the panel (JARVIS_CLAUDE_MODELS), by full name. */
  claudeModels: string[];
  pluginDirs: string[];
  workDir: string;
  askTimeoutMs: number;
  /** Claude Code's permission mode until the owner picks one in the settings window (JARVIS_CLAUDE_PERMISSION_MODE). */
  claudePermissionMode: PermissionMode;
  /** Claude Code's Code Mode (JARVIS_CLAUDE_CODE_MODE, on unless `0`). */
  claudeCodeMode: boolean;
  /** Set when TYPESAFE_API_KEY is: Jev reads answers the plain word lists cannot. The value is never printed. */
  typesafeApiKey: string | undefined;
  allowedOrigins: string[];
  clientTokenPath: string;
  /**
   * Which Chrome Jarvis works pages in (JARVIS_BROWSER): `separate`, a Chrome of Jarvis's own that it starts and
   * closes, whose profile (and so the owner's sign-ins there) is kept in the data folder; or `own`, the owner's
   * everyday Chrome, in a tab of Jarvis's own, which needs Chrome's remote debugging switched on.
   */
  browser: 'own' | 'separate';
  /** Which harness thinks (JARVIS_HARNESS): Claude Code on the owner's subscription, or Pi on a model's API key. */
  harness: 'claude-code' | 'pi';
  /** Pi's model as `provider/model-id` (JARVIS_PI_MODEL), for example `anthropic/claude-sonnet-4-6`. */
  piModel: { provider: string; id: string } | undefined;
  /** More Pi models the owner can switch to on the panel (JARVIS_PI_MODELS), each `provider/model-id`. */
  piModels: { provider: string; id: string }[];
  /** Pi's thinking level (JARVIS_PI_THINKING). */
  piThinking: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined;
}

/**
 * The Claude models offered on the panel by default. Full names, not aliases such as `opus`, because Claude
 * Code's Code Mode needs them.
 */
export const DEFAULT_CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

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
  const mode = env.JARVIS_CLAUDE_PERMISSION_MODE ?? 'auto';
  if (!isPermissionMode(mode)) {
    throw new Error(`JARVIS_CLAUDE_PERMISSION_MODE must be auto, default or acceptEdits: ${mode}`);
  }
  const browser = env.JARVIS_BROWSER ?? 'separate';
  if (browser !== 'own' && browser !== 'separate') {
    throw new Error(`JARVIS_BROWSER must be own or separate: ${browser}`);
  }
  const harness = env.JARVIS_HARNESS ?? 'claude-code';
  if (harness !== 'claude-code' && harness !== 'pi') {
    throw new Error(`JARVIS_HARNESS must be claude-code or pi: ${harness}`);
  }
  const piModel = readPiModel(env.JARVIS_PI_MODEL);
  if (harness === 'pi' && !piModel) {
    throw new Error('JARVIS_PI_MODEL must name the model as provider/model-id when JARVIS_HARNESS is pi');
  }
  const thinking = env.JARVIS_PI_THINKING || undefined;
  if (thinking !== undefined && !(THINKING as readonly string[]).includes(thinking)) {
    throw new Error(`JARVIS_PI_THINKING must be one of ${THINKING.join(', ')}: ${thinking}`);
  }
  return {
    port,
    dataDir,
    claudeBin: env.JARVIS_CLAUDE_BIN || claudeProgram(),
    claudeModel: env.JARVIS_CLAUDE_MODEL || undefined,
    claudeModels: env.JARVIS_CLAUDE_MODELS === undefined ? DEFAULT_CLAUDE_MODELS : list(env.JARVIS_CLAUDE_MODELS),
    pluginDirs: (env.JARVIS_PLUGIN_DIRS ?? '').split(':').filter(Boolean),
    workDir: env.JARVIS_WORKDIR ?? join(homedir(), 'Jarvis'),
    askTimeoutMs: (Number.isFinite(askSeconds) && askSeconds > 0 ? askSeconds : 120) * 1000,
    claudePermissionMode: mode,
    claudeCodeMode: env.JARVIS_CLAUDE_CODE_MODE !== '0',
    typesafeApiKey: env.TYPESAFE_API_KEY || undefined,
    allowedOrigins: [
      // The desktop app's page (macOS / Windows).
      'tauri://localhost',
      'http://tauri.localhost',
      ...(env.JARVIS_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
    ],
    clientTokenPath: join(dataDir, 'client-token'),
    browser,
    harness,
    piModel,
    piModels: list(env.JARVIS_PI_MODELS ?? '').map((value) => readPiModel(value) as { provider: string; id: string }),
    piThinking: thinking as WrapperConfig['piThinking'],
  };
}

/** A `,`-separated list, without blanks or repeats. */
function list(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

/** A short name for a Claude model on the panel: `claude-opus-5-5` is Opus 5.5. Other names stay as they are. */
export function claudeModelLabel(id: string): string {
  const match = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
  if (!match) return id;
  const [, family = '', version = ''] = match;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.replace(/-/g, '.')}`;
}

function readPiModel(value: string | undefined): WrapperConfig['piModel'] {
  if (!value) return undefined;
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) {
    throw new Error(`JARVIS_PI_MODEL must be provider/model-id: ${value}`);
  }
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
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
