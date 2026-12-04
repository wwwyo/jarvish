import { describe, expect, it } from 'vitest';

import { nextReport, parseArgs, refusePull } from '../../scripts/desktop-restart.ts';

describe('bun run desktop:restart', () => {
  it('pulls by default, and takes --no-pull, --if-changed, --keep-previous and --report', () => {
    expect(parseArgs([])).toEqual({ pull: true, ifChanged: false, keepPrevious: false });
    expect(parseArgs(['--no-pull'])).toEqual({ pull: false, ifChanged: false, keepPrevious: false });
    expect(parseArgs(['--if-changed'])).toEqual({ pull: true, ifChanged: true, keepPrevious: false });
    expect(parseArgs(['--no-pull', '--keep-previous', '--report', '/data/restart.json'])).toEqual({
      pull: false,
      ifChanged: false,
      keepPrevious: true,
      report: '/data/restart.json',
    });
    expect(() => parseArgs(['--report'])).toThrow('--report needs a file');
    expect(() => parseArgs(['--report', '--no-pull'])).toThrow('--report needs a file');
  });

  it('keeps who asked for the restart in its report, with the newest state', () => {
    const at = new Date('2026-12-04T00:00:00Z');
    const kept = { state: 'building', at: 'x', conversationId: 'c1', message: 'old', reported: true };
    expect(nextReport(kept, 'build-failed', 'bun run desktop:build failed', at)).toEqual({
      state: 'build-failed',
      at: '2026-12-04T00:00:00.000Z',
      conversationId: 'c1',
      message: 'bun run desktop:build failed',
    });
    expect(nextReport(null, 'done', undefined, at)).toEqual({ state: 'done', at: '2026-12-04T00:00:00.000Z' });
  });

  it('refuses an unknown option, and --if-changed without the pull', () => {
    expect(() => parseArgs(['--force'])).toThrow('unknown option: --force');
    expect(() => parseArgs(['--no-pull', '--if-changed'])).toThrow('--if-changed needs the pull');
  });

  it('pulls only main with no changes to tracked files', () => {
    expect(refusePull({ branch: 'main', changes: '' })).toBeUndefined();
    expect(refusePull({ branch: 'claude/notch', changes: '' })).toContain('on claude/notch, not main');
    expect(refusePull({ branch: 'HEAD', changes: '' })).toContain('not main');
    expect(refusePull({ branch: 'main', changes: ' M app/Notch.tsx\n' })).toContain('M app/Notch.tsx');
  });
});
