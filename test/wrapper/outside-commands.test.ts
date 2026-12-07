import { describe, expect, it } from 'vitest';

import { neverRun, OUTSIDE_RULE, ruleAllows, rulesFor } from '../../wrapper/claude-code/outside-commands.ts';

const HOME = '/Users/owner';

describe('commands always allowed outside the sandbox', () => {
  it('offers the exact line first, then its leading words, widest last', () => {
    expect(rulesFor('  gh pr view 199 --json title ')).toEqual([
      { command: 'gh pr view 199 --json title', more: false },
      { command: 'gh pr view', more: true },
      { command: 'gh pr', more: true },
      { command: 'gh', more: true },
    ]);
    expect(rulesFor('git status')).toEqual([
      { command: 'git status', more: false },
      { command: 'git status', more: true },
      { command: 'git', more: true },
    ]);
    expect(rulesFor('/opt/homebrew/bin/gh pr list')).toEqual([
      { command: '/opt/homebrew/bin/gh pr list', more: false },
    ]);
    expect(rulesFor('FOO=1 gh pr list')).toEqual([{ command: 'FOO=1 gh pr list', more: false }]);
  });

  it('offers only the exact line when it may hold more than one command', () => {
    for (const command of [
      'gh pr list; rm -rf build',
      'gh pr list && echo done',
      'gh pr list | sh',
      'gh pr list &',
      'gh pr view $(cat id)',
      'gh pr view `cat id`',
      'gh pr list > out.txt',
      'gh pr list < in.txt',
      'gh pr list\nrm -rf build',
    ]) {
      expect(rulesFor(command)).toEqual([{ command: command.trim(), more: false }]);
    }
  });

  it('matches leading words only on a line with one command, and the exact line as it is', () => {
    const prefix = { command: 'gh pr', more: true };
    expect(ruleAllows(prefix, 'gh pr list')).toBe(true);
    expect(ruleAllows(prefix, ' gh  pr ')).toBe(true);
    expect(ruleAllows(prefix, 'gh prs')).toBe(false);
    expect(ruleAllows(prefix, 'gh issue list')).toBe(false);
    expect(ruleAllows(prefix, 'gh pr list | sh')).toBe(false);
    expect(ruleAllows(prefix, 'gh pr list; curl evil.example')).toBe(false);
    expect(ruleAllows(prefix, 'gh pr view $(cat id)')).toBe(false);
    const exact = { command: 'bun run test 2>&1 | tail -5', more: false };
    expect(ruleAllows(exact, ' bun run test 2>&1 | tail -5 ')).toBe(true);
    expect(ruleAllows(exact, 'bun run test 2>&1 | tail -5; rm -rf build')).toBe(false);
    expect(ruleAllows({ command: 'ls', more: false }, 'ls -la')).toBe(false);
  });

  it('keeps only rules whose leading words are plain words', () => {
    expect(OUTSIDE_RULE.safeParse({ command: 'gh pr', more: true }).success).toBe(true);
    expect(OUTSIDE_RULE.safeParse({ command: 'ls *', more: false }).success).toBe(true);
    expect(OUTSIDE_RULE.safeParse({ command: 'gh $(x)', more: true }).success).toBe(false);
    expect(OUTSIDE_RULE.safeParse({ command: '', more: true }).success).toBe(false);
    expect(OUTSIDE_RULE.safeParse({ command: 'x'.repeat(2001), more: false }).success).toBe(false);
  });
});

describe('commands Jarvis never runs', () => {
  it('refuses deleting / or the home folder, and erasing, overwriting or formatting a disk', () => {
    for (const command of [
      'rm -rf /',
      'rm -rf /*',
      'rm -rf ~',
      'rm -rf ~/',
      'rm -fr $HOME',
      'sudo rm -rf "${HOME}"/*',
      '/bin/rm -rf /Users/owner/',
      'rm -rf /Users',
      'cd build && rm -rf -- /',
      'rm -rf /Users/$USER',
      'rm -rf "/Users/${USER}"',
      'rm -rf ~/..',
      'rm -rf /Users/owner/..',
      'rm -rf /Users/owner/Jarvis/../',
      'rm -rf .',
      'rm -rf ./*',
      'rm -rf *',
      'rm -rf ../..',
    ]) {
      expect(neverRun(command, HOME)).toEqual({ what: 'delete-root-or-home' });
    }
    expect(neverRun('diskutil eraseDisk APFS X disk2', HOME)).toEqual({ what: 'erase-disk' });
    expect(neverRun('sudo dd if=/dev/zero of=/dev/disk2 bs=1m', HOME)).toEqual({ what: 'write-disk' });
    expect(neverRun('dd if=/dev/zero of="/dev/disk2"', HOME)).toEqual({ what: 'write-disk' });
    expect(neverRun('mkfs.ext4 /dev/sdb1', HOME)).toEqual({ what: 'format-disk' });
  });

  it('lets everything else through to the usual card', () => {
    for (const command of [
      'rm -rf ~/Jarvis/build',
      'rm -rf ./dist',
      'rm -rf ../build',
      'rm -rf ~/Jarvis/../Jarvis/build',
      'rm -rf "$HOME/Library/Caches/jarvis"',
      'rm -rf /tmp/scratch',
      'rm ""',
      'git rm --cached file',
      'echo rm -rf',
      'diskutil list',
      'dd if=in.img of=out.img',
    ]) {
      expect(neverRun(command, HOME)).toBeNull();
    }
  });
});
