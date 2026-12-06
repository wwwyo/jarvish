import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import capabilities from '../src-tauri/capabilities/default.json' with { type: 'json' };
import tauri from '../src-tauri/tauri.conf.json' with { type: 'json' };
import { EVAL_FILES, WINDOWS } from '../src/desktop.ts';
import { SPACE_NAME } from '../src/ui/space-name.ts';
import { EvalFolder, newId } from '../wrapper/transcription-eval.ts';

const ROOT = join(import.meta.dirname, '..');
const FIXTURES = join(ROOT, 'test', 'fixtures', 'data');

function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

describe('what the app and its native side share', () => {
  it('names the windows tauri.conf.json makes and the capability covers', () => {
    const made = tauri.app.windows.map((window) => window.label);
    expect(made).toEqual(expect.arrayContaining([WINDOWS.panel, WINDOWS.actions, WINDOWS.settings, WINDOWS.spaces]));
    expect(capabilities.windows).toEqual(
      expect.arrayContaining([
        WINDOWS.panel,
        WINDOWS.actions,
        WINDOWS.settings,
        WINDOWS.context,
        WINDOWS.eval,
        WINDOWS.spaces,
        `${WINDOWS.spacePrefix}*`,
      ]),
    );
  });

  it('calls only commands the native side registers', () => {
    const main = readFileSync(join(ROOT, 'src-tauri', 'src', 'main.rs'), 'utf8');
    const handler = /generate_handler!\[([^\]]*)\]/.exec(main)?.[1] ?? '';
    const registered = new Set(handler.split(',').flatMap((path) => path.trim().split('::').slice(-1)));
    const called = new Set(
      filesIn(join(ROOT, 'app'))
        .filter((file) => /\.tsx?$/.test(file))
        .flatMap((file) =>
          [...readFileSync(file, 'utf8').matchAll(/\binvoke(?:<[^(]*>)?\(\s*'([a-z_]+)'/g)].map((match) => match[1]),
        ),
    );
    expect(called.size).toBeGreaterThan(0);
    expect([...called].filter((name) => name && !registered.has(name))).toEqual([]);
  });

  it('takes space names up to the length the native side takes', () => {
    expect(SPACE_NAME.test('a'.repeat(WINDOWS.spaceNameMax))).toBe(true);
    expect(SPACE_NAME.test('a'.repeat(WINDOWS.spaceNameMax + 1))).toBe(false);
  });

  it("reads the transcription test's files as the native side writes them", () => {
    const folder = new EvalFolder(FIXTURES);
    const [summary] = folder.sets();
    expect(summary).toBeDefined();
    const view = folder.view(summary?.id ?? '');
    expect(view?.set.sentences).toHaveLength(2);
    expect(view?.recorded).toEqual([0]);
    expect(view?.runs).toHaveLength(1);
    const run = view?.runs[0];
    expect(run?.id).toBe(newId(new Date(run?.at ?? '')));
    expect(readdirSync(join(FIXTURES, EVAL_FILES.folder, summary?.id ?? '', EVAL_FILES.runs))).toEqual([
      `${run?.id}.json`,
    ]);
  });
});
