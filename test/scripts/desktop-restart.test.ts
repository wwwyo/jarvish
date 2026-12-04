import { describe, expect, it } from 'vitest';

import { parseArgs, refusePull } from '../../scripts/desktop-restart.ts';

describe('bun run desktop:restart', () => {
  it('pulls by default, and takes --no-pull and --if-changed', () => {
    expect(parseArgs([])).toEqual({ pull: true, ifChanged: false });
    expect(parseArgs(['--no-pull'])).toEqual({ pull: false, ifChanged: false });
    expect(parseArgs(['--if-changed'])).toEqual({ pull: true, ifChanged: true });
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
