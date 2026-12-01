// Runs the pinned desktop and browser CLIs (agent-desktop, agent-browser) and reads the one JSON answer each
// prints. They run with Node from the wrapper's own node_modules, never through a shell, and keep their state
// in a folder of Jarvis's that is emptied when the wrapper starts and stops.
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export type CliResult = { ok: true; data: unknown } | { ok: false; code: string; message: string };
export type Cli = (args: string[]) => Promise<CliResult>;

const require = createRequire(import.meta.url);

/** The launcher script of an installed package (its `bin` entry). */
export function packageScript(pkg: string, script: string): string {
  return join(dirname(require.resolve(`${pkg}/package.json`)), script);
}

export function nodeCli(
  script: string,
  env: Record<string, string>,
  options: { flags?: string[]; timeoutMs?: number } = {},
): Cli {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return (args) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [script, ...(options.flags ?? []), ...args],
        { env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => resolve(readAnswer(String(stdout), error, String(stderr))),
      );
    });
}

/**
 * agent-desktop answers `{ok, data | error: {code, message}}`, agent-browser `{success, data, error: string}`.
 * Anything else is a failure with the start of what it printed.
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
  const why = (stderr.trim() || error?.message || 'no answer').slice(0, 500);
  return { ok: false, code: error ? 'FAILED' : 'NO_ANSWER', message: why };
}

/** Empties a state folder and makes it again, readable by the owner only. */
export function resetStateDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true, mode: 0o700 });
}
