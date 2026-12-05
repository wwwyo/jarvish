import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { BIN_DIR, BUNDLED } from '../bundled.ts';

export type CliResult = { ok: true; data: unknown } | { ok: false; code: string; message: string };
export type Cli = (args: string[]) => Promise<CliResult>;

const require = createRequire(import.meta.url);

export function packageScript(pkg: string, script: string): string {
  return join(dirname(require.resolve(`${pkg}/package.json`)), script);
}

export interface CliProgram {
  command: string[];
  env: Record<string, string>;
}

export function desktopProgram(bundled: boolean = BUNDLED): CliProgram {
  return bundled
    ? {
        command: [join(BIN_DIR, 'agent-desktop')],
        env: { AGENT_DESKTOP_MACOS_HELPER_PATH: join(BIN_DIR, 'agent-desktop-macos-helper') },
      }
    : { command: [process.execPath, packageScript('agent-desktop', 'bin/agent-desktop')], env: {} };
}

export function browserProgram(bundled: boolean = BUNDLED): CliProgram {
  return bundled
    ? { command: [join(BIN_DIR, 'agent-browser')], env: {} }
    : { command: [process.execPath, packageScript('agent-browser', 'bin/agent-browser.js')], env: {} };
}

export function nodeCli(
  script: string,
  env: Record<string, string>,
  options: { flags?: string[]; timeoutMs?: number; signal?: AbortSignal } = {},
): Cli {
  return programCli({ command: [process.execPath, script], env: {} }, env, options);
}

export function programCli(
  program: CliProgram,
  env: Record<string, string>,
  options: { flags?: string[]; timeoutMs?: number; signal?: AbortSignal } = {},
): Cli {
  const [file = '', ...before] = program.command;
  const timeoutMs = options.timeoutMs ?? 60_000;
  return (args) =>
    new Promise((resolve) => {
      if (options.signal?.aborted) return resolve({ ok: false, code: 'FAILED', message: 'stopped' });
      /* oxlint-disable jarvish/no-comments */
      // Its own process group: the launcher starts a native child and does not pass signals on, so a timeout
      // stops the whole group. The owner's Chrome is never in it (agent-browser only attaches to it).
      /* oxlint-enable jarvish/no-comments */
      const child = spawn(file, [...before, ...(options.flags ?? []), ...args], {
        env: { ...process.env, ...program.env, ...env },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      child.stdout.on('data', (chunk: Buffer) => {
        if (stdout.length < MAX_OUTPUT) stdout += chunk;
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_OUTPUT) stderr += chunk;
      });
      const timer = setTimeout(() => {
        timedOut = true;
        stopGroup(child.pid);
      }, timeoutMs);
      let aborted = false;
      const abort = () => {
        aborted = true;
        stopGroup(child.pid);
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      const done = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
      };
      child.on('error', (error) => {
        done();
        resolve(readAnswer('', error, stderr));
      });
      child.on('close', (code, signal) => {
        done();
        if (timedOut) return resolve({ ok: false, code: 'TIMEOUT', message: `timed out after ${timeoutMs} ms` });
        if (aborted) return resolve({ ok: false, code: 'STOPPED', message: 'stopped' });
        const failed = code !== 0 ? new Error(`exited with ${code ?? signal}`) : null;
        resolve(readAnswer(stdout, failed, stderr));
      });
    });
}

const MAX_OUTPUT = 16 * 1024 * 1024;

const LAUNCHER_NOTICE = ['agent-desktop: this command runs through the Node launcher', 'Allow it and reinstall'];

function stopGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {}
}

export const NO_ANSWER = 'NO_ANSWER';

export function readAnswer(stdout: string, error: Error | null, stderr: string): CliResult {
  const line = stdout
    .trim()
    .split('\n')
    .reverse()
    .find((text) => text.trim().startsWith('{'));
  if (line) {
    try {
      const body = JSON.parse(line) as Record<string, unknown>;
      if (body.ok === true || body.success === true) return { ok: true, data: body.data ?? null };
      if (body.ok === false || body.success === false) {
        const failure = body.error;
        if (failure && typeof failure === 'object') {
          const { code, message } = failure as Record<string, unknown>;
          return { ok: false, code: typeof code === 'string' ? code : 'FAILED', message: String(message ?? '') };
        }
        return { ok: false, code: 'FAILED', message: String(failure ?? '') };
      }
    } catch {}
  }
  const printed = stderr
    .split('\n')
    .filter((text) => !LAUNCHER_NOTICE.some((start) => text.startsWith(start)))
    .join('\n')
    .trim();
  const why = (printed || error?.message || 'no answer').slice(0, 500);
  return { ok: false, code: NO_ANSWER, message: why };
}

export function resetStateDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true, mode: 0o700 });
}
