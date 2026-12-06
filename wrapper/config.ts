import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DATA_DIR, DEFAULT_PORT } from '../src/desktop.ts';
import { isPermissionMode, type PermissionMode } from '../src/permission-mode.ts';
import { claudeProgram } from './claude-code/program.ts';

export interface WrapperConfig {
  port: number;
  dataDir: string;
  claudeBin: string;
  claudeModel: string;
  claudeModels: string[];
  workModel: string;
  pluginDirs: string[];
  workDir: string;
  memoryDir: string;
  actionTimeoutMs: number;
  claudePermissionMode: PermissionMode;
  typesafeApiKey: string | undefined;
  allowedOrigins: string[];
  clientTokenPath: string;
  browser: 'own' | 'separate';
  harness: 'claude-code' | 'pi';
  piModel: { provider: string; id: string } | undefined;
  piModels: { provider: string; id: string }[];
  piThinking: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined;
}

export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-5-5';

export const DEFAULT_WORK_MODEL = 'claude-opus-5-5';

export const DEFAULT_CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export function readConfig(env: NodeJS.ProcessEnv = process.env): WrapperConfig {
  const port = Number(env.JARVIS_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535)
    throw new Error(`JARVIS_PORT is not a port: ${env.JARVIS_PORT}`);
  const dataDir =
    env[DATA_DIR.env] ?? join(homedir(), ...(process.platform === 'darwin' ? DATA_DIR.macos : DATA_DIR.other));
  const actionSeconds = Number(env.JARVIS_ACTION_TIMEOUT_SECONDS ?? 120);
  const mode = env.JARVIS_CLAUDE_PERMISSION_MODE ?? 'auto';
  if (!isPermissionMode(mode)) {
    throw new Error(`JARVIS_CLAUDE_PERMISSION_MODE must be auto, default, acceptEdits or bypassPermissions: ${mode}`);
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
    claudeModel: env.JARVIS_CLAUDE_MODEL || DEFAULT_CLAUDE_MODEL,
    claudeModels: env.JARVIS_CLAUDE_MODELS === undefined ? DEFAULT_CLAUDE_MODELS : list(env.JARVIS_CLAUDE_MODELS),
    workModel: env.JARVIS_WORK_MODEL || DEFAULT_WORK_MODEL,
    pluginDirs: (env.JARVIS_PLUGIN_DIRS ?? '').split(':').filter(Boolean),
    workDir: env.JARVIS_WORKDIR ?? join(homedir(), 'Jarvis'),
    memoryDir: env.JARVIS_MEMORY_DIR || join(homedir(), '.memory'),
    actionTimeoutMs: (Number.isFinite(actionSeconds) && actionSeconds > 0 ? actionSeconds : 120) * 1000,
    claudePermissionMode: mode,
    typesafeApiKey: env.TYPESAFE_API_KEY || undefined,
    allowedOrigins: [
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
