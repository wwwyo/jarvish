import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');

type Report = { diagnostics: { code?: string; message: string }[] };

function bunLint(args: string[], filename: string, input: string): string {
  const run = spawnSync('bun', ['lint', ...args, '--stdin', `--stdin-filename=${filename}`, '-f', 'json'], {
    cwd: ROOT,
    encoding: 'utf8',
    input,
  });
  if (run.stdout.trim() === '') throw new Error(`bun lint said nothing: ${run.stderr || run.error}`);
  return run.stdout;
}

export function codeProblems(code: string, filename: string): string[] {
  return (JSON.parse(bunLint([], filename, code)) as Report).diagnostics
    .filter((problem) => problem.code?.startsWith('jarvish('))
    .map((problem) => problem.message);
}

export function markdownProblems(markdown: string, filename: string): string[] {
  const [file] = JSON.parse(bunLint(['-c', 'lint/markdown.lint.config.ts'], filename, markdown)) as {
    messages: { message: string }[];
  }[];
  return file?.messages.map((problem) => problem.message) ?? [];
}
