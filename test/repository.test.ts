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

function triggers(workflow: string): string {
  const lines = workflow.replace(/(^|\s)#.*$/gm, '$1').split('\n');
  const start = lines.findIndex((line) => /^['"]?on['"]?:/.test(line));
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

describe('the repository', () => {
  it('holds no Anthropic API key', () => {
    const anthropicKey = new RegExp(['sk', 'ant', '[A-Za-z0-9_-]{20,}'].join('-'));
    const holding = tracked.filter((file) => anthropicKey.test(text(file) ?? ''));
    expect(holding).toEqual([]);
  });

  it('starts no workflow on pull_request_target, which GitHub blocks on public repositories', () => {
    const workflows = tracked.filter((file) => /^\.github\/workflows\/.+\.ya?ml$/.test(file));
    expect(workflows.length).toBeGreaterThan(0);
    const blocked = workflows.filter((file) => /\bpull_request_target\b/.test(triggers(text(file) ?? '')));
    expect(blocked).toEqual([]);
  });
});
