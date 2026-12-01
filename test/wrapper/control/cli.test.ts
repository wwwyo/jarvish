import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
});
