import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { nodeCli, readAnswer } from '../../../wrapper/control/cli.ts';
import { readPolicy } from '../../../wrapper/control/policy.ts';
import { areaOf, displayRects } from '../../../wrapper/control/screen.ts';

describe('reading the CLIs', () => {
  it("reads agent-desktop's and agent-browser's answers", () => {
    expect(readAnswer('{"version":"2.6","ok":true,"command":"x","data":{"a":1}}\n', null, '')).toEqual({
      ok: true,
      data: { a: 1 },
    });
    expect(readAnswer('{"ok":false,"error":{"code":"PERM_DENIED","message":"no"}}', new Error('exit 1'), '')).toEqual({
      ok: false,
      code: 'PERM_DENIED',
      message: 'no',
    });
    expect(readAnswer('{"success":false,"data":null,"error":"Chrome not found"}', null, '')).toEqual({
      ok: false,
      code: 'FAILED',
      message: 'Chrome not found',
    });
    expect(readAnswer('', new Error('spawn failed'), 'boom').ok).toBe(false);
  });

  it("gives NO_ANSWER when a CLI could not run, without agent-desktop's launcher note", () => {
    const stderr = [
      'agent-desktop: this command runs through the Node launcher because npm did not run the install script, which adds about 125 ms per call.',
      'Allow it and reinstall to link the native binary: npm install -g agent-desktop --allow-scripts=agent-desktop.',
      'Error: macOS helper not found: /x/agent-desktop-macos-helper',
    ].join('\n');
    expect(readAnswer('', new Error('exited with 1'), stderr)).toEqual({
      ok: false,
      code: 'NO_ANSWER',
      message: 'Error: macOS helper not found: /x/agent-desktop-macos-helper',
    });
    // The note alone on a step that answered is no failure.
    expect(readAnswer('{"ok":true,"data":1}', null, stderr).ok).toBe(true);
  });

  it('reads the policy file on top of the defaults and refuses a broken one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-policy-'));
    const path = join(dir, 'control-policy.json');
    expect(readPolicy(path).operate).toBe('ask');
    writeFileSync(path, '{"operate":"allow","quit":"deny"}');
    expect(readPolicy(path)).toMatchObject({ look: 'allow', operate: 'allow', quit: 'deny' });
    writeFileSync(path, '{"operate":"sometimes"}');
    expect(() => readPolicy(path)).toThrow();
    writeFileSync(path, '{"everything":"allow"}');
    expect(() => readPolicy(path)).toThrow();
  });

  it('puts the main display first and splits it', () => {
    const rects = displayRects([
      { bounds: { x: 1440, y: 0, width: 1920, height: 1080 } },
      {
        primary: true,
        visible_bounds: { x: 0, y: 25, width: 1440, height: 875 },
        bounds: { x: 0, y: 0, width: 1440, height: 900 },
      },
    ]);
    expect(rects[0]).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
    expect(areaOf(rects[0] as never, 'left')).toEqual({ x: 0, y: 25, width: 720, height: 875 });
    expect(areaOf(rects[1] as never, 'bottom')).toEqual({ x: 1440, y: 540, width: 1920, height: 540 });
  });
});

describe('nodeCli', () => {
  it('puts the fixed flags before the command and reads the JSON answer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-cli-'));
    const script = join(dir, 'echo.mjs');
    writeFileSync(
      script,
      'console.log(JSON.stringify({ success: true, data: { args: process.argv.slice(2), home: process.env.HOME_FOR_TEST } }));',
    );
    try {
      const run = nodeCli(script, { HOME_FOR_TEST: 'here' }, { flags: ['--session', 'jarvis', '--json'] });
      expect(await run(['snapshot', '-i'])).toEqual({
        ok: true,
        data: { args: ['--session', 'jarvis', '--json', 'snapshot', '-i'], home: 'here' },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops the launcher and the child it started when a step takes too long', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-cli-'));
    const script = join(dir, 'hang.mjs');
    const pidFile = join(dir, 'child.pid');
    // Like the pinned launchers: a child that is not told when the launcher is stopped.
    writeFileSync(
      script,
      `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
setTimeout(() => {}, 60000);`,
    );
    try {
      const run = nodeCli(script, {}, { timeoutMs: 500 });
      const result = await run([]);
      expect(result.ok).toBe(false);
      const pid = Number(readFileSync(pidFile, 'utf8'));
      await new Promise((done) => setTimeout(done, 100));
      expect(stopped(pid)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops a running step and its child when told to stop', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-cli-'));
    const script = join(dir, 'hang.mjs');
    const pidFile = join(dir, 'child.pid');
    writeFileSync(
      script,
      `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
setTimeout(() => {}, 60000);`,
    );
    try {
      const stop = new AbortController();
      const run = nodeCli(script, {}, { timeoutMs: 60_000, signal: stop.signal });
      const step = run([]);
      while (!existsSync(pidFile)) await new Promise((done) => setTimeout(done, 20));
      stop.abort();
      const result = await step;
      expect(result).toMatchObject({ ok: false, message: 'stopped' });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      await new Promise((done) => setTimeout(done, 100));
      expect(stopped(pid)).toBe(true);
      // Once told to stop, a later step does not run at all.
      expect(await run([])).toMatchObject({ ok: false, message: 'stopped' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Gone, or a zombie waiting for a parent that does not reap (as PID 1 in some containers). */
function stopped(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return true;
  }
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.startsWith('Z') ?? false;
  } catch {
    return false;
  }
}
