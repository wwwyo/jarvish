import { describe, expect, it } from 'vitest';

import { answersAs, Outcome, OUTCOMES, parseArgs, refusePull, summary } from '../../scripts/desktop-restart.ts';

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

  it('pulls only main with no changes to tracked files, and says why not', () => {
    expect(refusePull({ branch: 'main', changes: '' })).toBeUndefined();
    expect(refusePull({ branch: 'claude/notch', changes: '' })).toEqual({
      reason: 'branch',
      message: 'the checkout is on claude/notch, not main',
    });
    expect(refusePull({ branch: 'HEAD', changes: '' })?.reason).toBe('branch');
    const changed = refusePull({ branch: 'main', changes: 'M app/Notch.tsx\nM README.md' });
    expect(changed?.reason).toBe('changes');
    expect(changed?.message).toContain('M app/Notch.tsx, M README.md');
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

  it('takes the app as up only when its wrapper answers as the commit just built', () => {
    const head = '3aaf391e781b4d44418feeebb729c4f2115a1746';
    expect(answersAs({ ok: true, build: '3aaf391e781b' }, head)).toBe(true);
    expect(answersAs({ ok: true, build: '3aaf391e781b-dirty' }, head)).toBe(true);
    // An older build still answering (the bundle was not replaced, or another Jarvis holds the port).
    expect(answersAs({ ok: true, build: 'fdbd8dfe08f1' }, head)).toBe(false);
    // A wrapper from before builds were stamped, or one run from a checkout, is taken as it is.
    expect(answersAs({ ok: true }, head)).toBe(true);
    expect(answersAs({ ok: true, build: null }, head)).toBe(true);
    // The previous app put back is checked for being up only.
    expect(answersAs({ ok: true, build: 'fdbd8dfe08f1' })).toBe(true);
  });
});
