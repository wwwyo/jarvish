import { describe, expect, it } from 'vitest';

import { takingTurns } from '../../extension/turns.ts';

function later(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe('steps on one tab', () => {
  it('run one at a time, so a step finds the page as it left it', async () => {
    const inTurn = takingTurns(1_000);
    const seen: string[] = [];
    const step = (name: string, ms: number) =>
      inTurn(1, async () => {
        seen.push(`${name} starts`);
        await later(ms);
        seen.push(`${name} ends`);
        return name;
      });
    expect(await Promise.all([step('a', 30), step('b', 0)])).toEqual(['a', 'b']);
    expect(seen).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
  });

  it('run side by side on different tabs, go on after a failure and stop waiting on a step that hangs', async () => {
    const inTurn = takingTurns(20);
    void inTurn(1, () => new Promise(() => undefined));
    await expect(inTurn(2, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await inTurn(2, async () => 'after')).toBe('after');
    expect(await inTurn(1, async () => 'next')).toBe('next');
  });

  it('give each step its whole time once its turn comes, not from when it was queued', async () => {
    const inTurn = takingTurns(40);
    const seen: string[] = [];
    const step = (name: string, ms: number) =>
      inTurn(1, async () => {
        seen.push(`${name} starts`);
        await later(ms);
        seen.push(`${name} ends`);
      });
    await Promise.all([step('a', 30), step('b', 30), step('c', 30)]);
    expect(seen).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  });

  it('tell a step that ran past its time to stop, so it sends nothing after the next step starts', async () => {
    const inTurn = takingTurns(20);
    const seen: string[] = [];
    const slow = inTurn(1, async (expired) => {
      seen.push('a first key');
      await later(40);
      if (expired.aborted) return 'a stopped';
      seen.push('a second key');
      return 'a done';
    });
    const next = inTurn(1, async (expired) => {
      seen.push(`b starts (${expired.aborted ? 'expired' : 'live'})`);
      return 'b';
    });
    expect(await Promise.all([slow, next])).toEqual(['a stopped', 'b']);
    expect(seen).toEqual(['a first key', 'b starts (live)']);
  });
});
