import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const SECRET = ['not', 'a', 'real', 'secret', 'x'.repeat(12)].join('-');
const WRAPPER = join(import.meta.dirname, '..');

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function standIn(code: number): string {
  const folder = mkdtempSync(join(tmpdir(), 'jarvis-security-'));
  folders.push(folder);
  const program = join(folder, 'security');
  writeFileSync(
    program,
    `#!/bin/sh\nif [ "$1" = -i ]; then cat >/dev/null; fi\necho '${SECRET}'\necho '${SECRET}' >&2\nexit ${code}\n`,
  );
  chmodSync(program, 0o700);
  return program;
}

function inAProcessOfItsOwn(call: string): { said: string; answer: unknown } {
  const keychain = pathToFileURL(join(WRAPPER, 'keychain.ts')).href;
  const code = `import { readSecurityAt, runSecurityAt } from ${JSON.stringify(keychain)};\nconst answer = await ${call};\nprocess.stdout.write('\\n' + JSON.stringify({ answer }));\n`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  const said = `${out.stdout}\n${out.stderr}`;
  const last = out.stdout.trim().split('\n').at(-1) ?? '{}';
  return { said, answer: (JSON.parse(last) as { answer?: unknown }).answer };
}

function wrapperFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(path).isDirectory() ? wrapperFiles(path) : name.endsWith('.ts') ? [path] : [];
  });
}

describe('what security prints', () => {
  it('gives back only the exit code of a command that changes the Keychain', () => {
    const cases: [number, string][] = [
      [0, `runSecurityAt(${JSON.stringify(standIn(0))})(['-i'], 'add-generic-password\\n')`],
      [44, `runSecurityAt(${JSON.stringify(standIn(44))})(['find-generic-password'])`],
      [1, `runSecurityAt(${JSON.stringify(standIn(1))})(['-i'], 'delete-generic-password\\n')`],
    ];
    for (const [code, call] of cases) {
      const { said, answer } = inAProcessOfItsOwn(call);
      expect(answer).toBe(code);
      expect(said).not.toContain(SECRET);
    }
  });

  it('gives a read item only to the caller, and nothing when the read failed', () => {
    const read = inAProcessOfItsOwn(`readSecurityAt(${JSON.stringify(standIn(0))})(['find-generic-password', '-w'])`);
    expect(read.answer).toBe(SECRET);
    expect(read.said.split(SECRET)).toHaveLength(2);
    const failed = inAProcessOfItsOwn(
      `readSecurityAt(${JSON.stringify(standIn(44))})(['find-generic-password', '-w'])`,
    );
    expect(failed.answer).toBeNull();
    expect(failed.said).not.toContain(SECRET);
  });

  it('is run only from keychain.ts', () => {
    const running = wrapperFiles(WRAPPER).filter(
      (file) =>
        !file.endsWith(join('server', 'keychain.ts')) &&
        /\b(?:execFile|execFileSync|spawn|spawnSync)\(\s*SECURITY\b/.test(readFileSync(file, 'utf8')),
    );
    expect(running).toEqual([]);
  });
});
