import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);

function text(file: string): string | null {
  if (!lstatSync(join(ROOT, file)).isFile()) return null;
  const bytes = readFileSync(join(ROOT, file));
  return bytes.includes(0) ? null : bytes.toString('utf8');
}

describe('the repository', () => {
  it('holds no Anthropic API key', () => {
    const anthropicKey = new RegExp(['sk', 'ant', '[A-Za-z0-9_-]{20,}'].join('-'));
    const holding = tracked.filter((file) => anthropicKey.test(text(file) ?? ''));
    expect(holding).toEqual([]);
  });

  it("runs no package's install script on a pull request's own files", () => {
    const workflows = tracked.filter((file) => /^\.github\/workflows\/.+\.ya?ml$/.test(file));
    expect(workflows.length).toBeGreaterThan(0);
    const unguarded = workflows.flatMap((file) => {
      const workflow = text(file) ?? '';
      if (!/^\s+pull_request_target:/m.test(workflow)) return [];
      return [...workflow.matchAll(/\bbun (?:install|i|add)\b[^\n]*/g)]
        .map((match) => match[0])
        .filter((command) => !command.includes('--ignore-scripts'))
        .map((command) => `${file}: ${command}`);
    });
    expect(unguarded).toEqual([]);
  });
});
