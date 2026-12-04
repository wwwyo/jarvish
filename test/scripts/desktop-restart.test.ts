import { describe, expect, it } from 'vitest';

import { Outcome, OUTCOMES, parseArgs, refusePull, summary } from '../../scripts/desktop-restart.ts';

describe('bun run desktop:restart', () => {
  it('pulls by default, and takes --no-pull, --if-changed and --detach', () => {
    expect(parseArgs([])).toEqual({ pull: true, ifChanged: false, detach: false });
    expect(parseArgs(['--no-pull'])).toEqual({ pull: false, ifChanged: false, detach: false });
    expect(parseArgs(['--if-changed', '--detach'])).toEqual({ pull: true, ifChanged: true, detach: true });
  });

  it('refuses an unknown option, and --if-changed without the pull', () => {
    expect(() => parseArgs(['--force'])).toThrow('unknown option: --force');
    expect(() => parseArgs(['--no-pull', '--if-changed'])).toThrow('--if-changed needs the pull');
    try {
      parseArgs(['--force']);
    } catch (error) {
      expect(error).toBeInstanceOf(Outcome);
      expect((error as Outcome).status).toBe('refused');
    }
  });

  it('pulls only main with no changes to tracked files', () => {
    expect(refusePull({ branch: 'main', changes: '' })).toBeUndefined();
    expect(refusePull({ branch: 'claude/notch', changes: '' })).toContain('on claude/notch, not main');
    expect(refusePull({ branch: 'HEAD', changes: '' })).toContain('not main');
    expect(refusePull({ branch: 'main', changes: 'M app/Notch.tsx\nM README.md' })).toContain(
      'M app/Notch.tsx, M README.md',
    );
  });

  it('ends on one line and an exit code a caller can read', () => {
    expect(summary('rolled-back', 'Jarvis abc did not come up\nso')).toBe(
      'desktop:restart: rolled-back: Jarvis abc did not come up so',
    );
    expect(OUTCOMES.restarted).toBe(0);
    expect(
      new Set([OUTCOMES.refused, OUTCOMES.failed, OUTCOMES['quit-failed'], OUTCOMES['rolled-back'], OUTCOMES.down])
        .size,
    ).toBe(5);
  });
});
