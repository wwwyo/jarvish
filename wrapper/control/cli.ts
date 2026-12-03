// Runs the pinned desktop and browser CLIs (agent-desktop, agent-browser) and reads the one JSON answer each
// prints. From the repository they run with Node from the wrapper's own node_modules; in the app's executable they
// are the native programs the app ships beside it. Never through a shell, and they keep their state in a folder of
// Jarvis's that is emptied when the wrapper starts and stops.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { BIN_DIR, BUNDLED } from '../bundled.ts';

export type CliResult = { ok: true; data: unknown } | { ok: false; code: string; message: string };
export type Cli = (args: string[]) => Promise<CliResult>;

const require = createRequire(import.meta.url);

/** The launcher script of an installed package (its `bin` entry). */
export function packageScript(pkg: string, script: string): string {
  return join(dirname(require.resolve(`${pkg}/package.json`)), script);
}

/** How a control CLI is started: the program and the arguments before the CLI's own, and what it adds to the env. */
export interface CliProgram {
  command: string[];
  env: Record<string, string>;
}

/**
 * agent-desktop: its package's launcher run with Node, or, in the app's executable, the native program beside it
 * and its macOS helper (which the launcher would otherwise find).
 */
export function desktopProgram(bundled: boolean = BUNDLED): CliProgram {
  return bundled
    ? {
        command: [join(BIN_DIR, 'agent-desktop')],
        env: { AGENT_DESKTOP_MACOS_HELPER_PATH: join(BIN_DIR, 'agent-desktop-macos-helper') },
      }
    : { command: [process.execPath, packageScript('agent-desktop', 'bin/agent-desktop')], env: {} };
}

/** agent-browser: its package's launcher run with Node, or, in the app's executable, the native program beside it. */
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
      // Its own process group: the launcher starts a native child and does not pass signals on, so a timeout
      // stops the whole group. The owner's Chrome is never in it (agent-browser only attaches to it).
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
      // Stopping the wrapper stops a step still running, the same way.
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

/** The two lines agent-desktop's launcher prints once when its install script did not run. */
const LAUNCHER_NOTICE = ['agent-desktop: this command runs through the Node launcher', 'Allow it and reinstall'];

function stopGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/**
 * The code of a CLI that gave no answer of its own: it could not run at all (a missing or broken install, a
 * crash), as opposed to a step it ran and refused.
 */
export const NO_ANSWER = 'NO_ANSWER';

/**
 * agent-desktop answers `{ok, data | error: {code, message}}`, agent-browser `{success, data, error: string}`.
 * Anything else is NO_ANSWER with the start of what it printed, less agent-desktop's note that its install
 * script did not run: Jarvis runs it through that launcher on purpose (only esbuild runs install scripts).
 */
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
    } catch {
      // not the answer; fall through
    }
  }
  const printed = stderr
    .split('\n')
    .filter((text) => !LAUNCHER_NOTICE.some((start) => text.startsWith(start)))
    .join('\n')
    .trim();
  const why = (printed || error?.message || 'no answer').slice(0, 500);
  return { ok: false, code: NO_ANSWER, message: why };
}

/** Empties a state folder and makes it again, readable by the owner only. */
export function resetStateDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true, mode: 0o700 });
}
