import { describe, expect, it, vi } from 'vitest';

import { DictationLine, heardIntoField, type LineParts, type Marked, TurnEnds } from '../../app/dictation-line.ts';
import { type Destination, type FieldDestination, JARVIS } from '../../app/dictation.ts';
import type { CheckAnswer } from '../../wrapper/dictation-check.ts';

const MARKER = ' ⟦Jarvis⟧';
const slack: FieldDestination = { kind: 'field', app: 'Slack', pid: 41, terminal: false };
const ghostty: FieldDestination = { kind: 'field', app: 'Ghostty', pid: 42, terminal: true };

function fakeField(options: { said?: (turn: string) => number | null; turnEnd?: Promise<void> } = {}) {
  const steps: string[] = [];
  let field = '';
  const told: Marked[] = [];
  const parts: LineParts = {
    type: async (pid, text) => {
      steps.push(`type ${text}`);
      field += text;
      return pid === slack.pid || pid === ghostty.pid;
    },
    pressReturn: async () => {
      steps.push('return');
      return true;
    },
    read: async () => ({ app: 'Slack', pid: 41, text: field }),
    check: async (_app, turn): Promise<CheckAnswer> => {
      steps.push(`check ${turn}`);
      const p = options.said?.(turn) ?? null;
      return p === null ? { marker: null } : { marker: MARKER, p };
    },
    tell: async (marked) => {
      steps.push('tell');
      told.push(marked);
      return 'turn-1';
    },
    ended: async () => {
      await options.turnEnd;
      steps.push('ended');
    },
    wait: async () => undefined,
  };
  return { parts, steps, told, text: () => field };
}

describe('dictating with the check', () => {
  it('types the turn before checking it, and types nothing more when it is not a command', async () => {
    const fake = fakeField({ said: () => null });
    const line = new DictationLine(fake.parts);
    expect(await line.dictate('明日行きます', slack)).toBe('typed');
    expect(fake.steps).toEqual(['type 明日行きます', 'check 明日行きます']);
    expect(fake.told).toEqual([]);
  });

  it('types the marker after a turn above the threshold and hands Jarvis the whole field', async () => {
    const fake = fakeField({ said: (turn) => (turn === '短くして' ? 0.62 : null) });
    const line = new DictationLine(fake.parts);
    await line.dictate('あした行けます。', slack);
    await line.dictate('短くして', slack);
    expect(fake.text()).toBe(`あした行けます。短くして${MARKER}`);
    expect(fake.told).toEqual([
      { app: 'Slack', pid: 41, field: `あした行けます。短くして${MARKER}`, turn: '短くして', p: 0.62 },
    ]);
    expect(fake.steps.slice(-4)).toEqual(['check 短くして', `type ${MARKER}`, 'tell', 'ended']);
  });

  it('checks no terminal turn and no "send"', async () => {
    const fake = fakeField({ said: () => 0.9 });
    const line = new DictationLine(fake.parts);
    await line.dictate('make it shorter', ghostty);
    await line.dictate('送信', slack);
    expect(fake.steps).toEqual(['type make it shorter', 'return']);
  });

  it('holds the next turns while Jarvis works on a marked one and types them in order once its turn ends', async () => {
    let end = () => {};
    const turnEnd = new Promise<void>((resolve) => {
      end = resolve;
    });
    const fake = fakeField({ said: (turn) => (turn === '丁寧にして' ? 0.9 : null), turnEnd });
    const line = new DictationLine(fake.parts);
    const first = line.dictate('丁寧にして', slack);
    const second = line.dictate('それと', slack);
    const third = line.dictate('来週も', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('tell'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.steps).not.toContain('type それと');
    end();
    await Promise.all([first, second, third]);
    expect(fake.steps.slice(fake.steps.indexOf('tell'))).toEqual([
      'tell',
      'ended',
      'type それと',
      'check それと',
      'type 来週も',
      'check 来週も',
    ]);
  });

  it('types the turn as said and goes on when the check fails', async () => {
    const fake = fakeField();
    const line = new DictationLine({
      ...fake.parts,
      check: async () => {
        throw new Error('HTTP 500');
      },
    });
    expect(await line.dictate('短くして', slack)).toBe('typed');
    expect(await line.dictate('次の文', slack)).toBe('typed');
    expect(fake.text()).toBe('短くして次の文');
    expect(fake.told).toEqual([]);
  });

  it('sends nothing to Jarvis when the field moved to another app before the marker was read', async () => {
    const fake = fakeField({ said: () => 0.9 });
    const line = new DictationLine({ ...fake.parts, read: async () => ({ app: 'Mail', pid: 99, text: 'other' }) });
    await line.dictate('短くして', slack);
    expect(fake.told).toEqual([]);
  });
});

describe('where a heard turn goes', () => {
  const password: Destination = { kind: 'secure', app: 'Safari' };

  it('reaches the line only for a field of another app while dictation is on', async () => {
    const fake = fakeField({ said: () => 0.9 });
    const line = new DictationLine(fake.parts);
    expect(heardIntoField('短くして', JARVIS, JARVIS, true, line)).toBe(false);
    expect(heardIntoField('短くして', slack, slack, false, line)).toBe(false);
    expect(heardIntoField('短くして', password, password, true, line)).toBe(true);
    expect(heardIntoField('短くして', slack, password, true, line)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.steps).toEqual([]);
    expect(heardIntoField('短くして', slack, slack, true, line)).toBe(true);
    await vi.waitFor(() => expect(fake.steps).toContain('tell'));
    expect(fake.steps[0]).toBe('type 短くして');
  });
});

describe('waiting for the end of Jarvis’s turn', () => {
  it('ends on the turn-end event, even one that came first', async () => {
    const ends = new TurnEnds(60_000);
    const waiting = ends.ended('t1');
    ends.event({ type: 'turn-start', turnId: 't1' });
    ends.event({ type: 'turn-end', turnId: 't1' });
    await waiting;
    ends.event({ type: 'turn-end', turnId: 't2' });
    await ends.ended('t2');
  });

  it('gives up after the hold time', async () => {
    vi.useFakeTimers();
    try {
      const ends = new TurnEnds(1_000);
      let over = false;
      void ends.ended('never').then(() => {
        over = true;
      });
      await vi.advanceTimersByTimeAsync(999);
      expect(over).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(over).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
