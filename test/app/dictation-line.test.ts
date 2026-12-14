import { describe, expect, it, vi } from 'vitest';

import {
  beforeTurn,
  DictationLine,
  heardIntoField,
  type LineParts,
  type Marked,
  TurnEnds,
} from '../../app/dictation-line.ts';
import { type Destination, type FieldDestination, JARVIS } from '../../app/dictation.ts';
import type { CheckAnswer, CommandRun } from '../../wrapper/dictation-check.ts';

const MARKER = ' ⟦Jarvis⟧';
const TYPED = MARKER.trim();
const slack: FieldDestination = { kind: 'field', app: 'Slack', pid: 41, terminal: false };
const mail: FieldDestination = { kind: 'field', app: 'Mail', pid: 43, terminal: false };
const ghostty: FieldDestination = { kind: 'field', app: 'Ghostty', pid: 42, terminal: true };

function fakeField(
  options: {
    said?: (turn: string) => number | null;
    runs?: (turn: string) => CommandRun | null;
    turnEnd?: Promise<void>;
    tell?: (marked: Marked) => Promise<string | null>;
    front?: () => number;
    focused?: () => number;
    autocorrect?: (words: string) => string;
  } = {},
) {
  const steps: string[] = [];
  const fields = new Map<number, string>();
  const told: Marked[] = [];
  const befores: string[] = [];
  const text = (pid = slack.pid) => fields.get(pid) ?? '';
  const inFocus = (pid: number) => options.focused?.() ?? pid;
  const parts: LineParts = {
    type: async (pid, words) => {
      steps.push(`type ${words}`);
      const at = inFocus(pid);
      fields.set(at, text(at) + (options.autocorrect ?? ((typed: string) => typed))(words.trim()));
      return true;
    },
    pressKey: async (_pid, key) => {
      steps.push(`key ${key}`);
      return true;
    },
    run: async (commandId) => {
      steps.push(`run ${commandId}`);
      return true;
    },
    read: async () => {
      const pid = options.front?.() ?? slack.pid;
      return { app: pid === slack.pid ? 'Slack' : 'Mail', pid, text: text(inFocus(pid)) };
    },
    replace: async (pid, expected, next) => {
      const at = inFocus(pid);
      if (text(at) !== expected) return 'changed';
      steps.push(`replace ${next}`);
      fields.set(at, next);
      return 'replaced';
    },
    check: async (_app, turn, before): Promise<CheckAnswer> => {
      steps.push(`check ${turn}`);
      befores.push(before);
      const run = options.runs?.(turn) ?? null;
      const p = options.said?.(turn) ?? (run ? 0.9 : null);
      if (p === null) return { marker: null };
      return { marker: MARKER, p, candidate: run ? { name: run.id, confidence: 0.9 } : null, run };
    },
    tell: async (marked) => {
      steps.push('tell');
      told.push(marked);
      return options.tell ? options.tell(marked) : 'turn-1';
    },
    ended: async () => {
      await options.turnEnd;
      steps.push('ended');
    },
    wait: async () => undefined,
  };
  return { parts, steps, told, befores, text, fields };
}

function turnEnd() {
  let end = () => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { ended, end };
}

describe('dictating with the check', () => {
  it('types the turn before checking it, and types nothing more when it is not a command', async () => {
    const fake = fakeField({ said: () => null });
    const line = new DictationLine(fake.parts);
    expect(await line.dictate('明日行きます', slack)).toBe('typed');
    await vi.waitFor(() => expect(fake.steps).toEqual(['type 明日行きます', 'check 明日行きます']));
    expect(fake.told).toEqual([]);
  });

  it('types the marker after a turn above the threshold and hands Jarvis the whole field', async () => {
    const fake = fakeField({ said: (turn) => (turn === '短くして' ? 0.62 : null) });
    const line = new DictationLine(fake.parts);
    await line.dictate('あした行けます。', slack);
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.text()).toBe(`あした行けます。短くして${TYPED}`);
    expect(fake.told).toEqual([
      {
        kind: 'field',
        app: 'Slack',
        pid: 41,
        field: `あした行けます。短くして${TYPED}`,
        turn: '短くして',
        p: 0.62,
        candidate: null,
      },
    ]);
    expect(fake.steps.slice(-4)).toEqual(['check 短くして', `type ${MARKER}`, 'tell', 'ended']);
  });

  it('finds the turn after the app capitalizes it, curls its quotes or changes its spaces', async () => {
    const fake = fakeField({
      said: () => 0.8,
      autocorrect: (words) => words.replace(/^m/, 'M').replaceAll("'", '’').replace('it ', 'it  '),
    });
    const line = new DictationLine(fake.parts);
    await line.dictate("make it shorter, don't", slack);
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.told).toEqual([
      {
        kind: 'field',
        app: 'Slack',
        pid: 41,
        field: `Make it  shorter, don’t${TYPED}`,
        turn: "make it shorter, don't",
        p: 0.8,
        candidate: null,
      },
    ]);
  });

  it('checks no terminal turn', async () => {
    const fake = fakeField({ said: () => 0.9, runs: () => ({ id: 'send', kind: 'send', key: 'return' }) });
    const line = new DictationLine(fake.parts);
    await line.dictate('送信', ghostty);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.steps).toEqual(['type 送信']);
  });

  it('sends the text before the turn in the field with the check', async () => {
    const fake = fakeField({ said: () => null });
    const line = new DictationLine(fake.parts);
    await line.dictate('あした行けます。', slack);
    await line.dictate('よろしく', slack);
    await vi.waitFor(() => expect(fake.befores).toEqual(['', 'あした行けます。']));
  });

  it('never waits for a check before typing the next turn', async () => {
    let answer: (answer: CheckAnswer) => void = () => {};
    const fake = fakeField();
    const line = new DictationLine({
      ...fake.parts,
      check: () =>
        new Promise<CheckAnswer>((resolve) => {
          answer = resolve;
        }),
    });
    await line.dictate('短くして', slack);
    await line.dictate('次の文', slack);
    expect(fake.text()).toBe('短くして次の文');
    answer({ marker: null });
  });

  it('holds the next turns in that field while Jarvis works on a marked one, and types them in order once its turn ends', async () => {
    const { ended, end } = turnEnd();
    const fake = fakeField({ said: (turn) => (turn === '丁寧にして' ? 0.9 : null), turnEnd: ended });
    const line = new DictationLine(fake.parts);
    await line.dictate('丁寧にして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('tell'));
    const second = line.dictate('それと', slack);
    const third = line.dictate('来週も', slack);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.steps).not.toContain('type それと');
    end();
    await Promise.all([second, third]);
    const after = fake.steps.slice(fake.steps.indexOf('tell')).filter((step) => !step.startsWith('check'));
    expect(after).toEqual(['tell', 'ended', 'type それと', 'type 来週も']);
  });

  it('keeps typing into another app while one field waits on Jarvis', async () => {
    const { ended, end } = turnEnd();
    const fake = fakeField({ said: (turn) => (turn === '丁寧にして' ? 0.9 : null), turnEnd: ended });
    const line = new DictationLine(fake.parts);
    await line.dictate('丁寧にして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('tell'));
    expect(await line.dictate('了解です', mail)).toBe('typed');
    expect(fake.text(mail.pid)).toBe('了解です');
    end();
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

  it('types no marker when the field moved to another app before it', async () => {
    const fake = fakeField({ said: () => 0.9, front: () => mail.pid });
    const line = new DictationLine(fake.parts);
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('check 短くして'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.text()).toBe('短くして');
    expect(fake.told).toEqual([]);
  });

  it('takes the marker out again when Jarvis could not be told', async () => {
    const fake = fakeField({ said: () => 0.9, tell: async () => null });
    const line = new DictationLine(fake.parts);
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('replace 短くして'));
    expect(fake.text()).toBe('短くして');
  });

  it('takes the marker out again when telling Jarvis fails', async () => {
    const fake = fakeField({
      said: () => 0.9,
      tell: async () => {
        throw new Error('offline');
      },
    });
    const line = new DictationLine(fake.parts);
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('replace 短くして'));
    expect(fake.text()).toBe('短くして');
  });

  it('types no marker when the field in front no longer holds the turn', async () => {
    const fake = fakeField({ said: () => 0.9 });
    const line = new DictationLine({
      ...fake.parts,
      read: async () => ({ app: 'Slack', pid: 41, text: '別の下書き' }),
    });
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('check 短くして'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.steps).not.toContain(`type ${MARKER}`);
    expect(fake.told).toEqual([]);
  });

  it('takes the marker out again when reading the field fails after it', async () => {
    const fake = fakeField({ said: () => 0.9 });
    let reads = 0;
    const line = new DictationLine({
      ...fake.parts,
      read: async () => {
        reads += 1;
        if (reads === 3) throw new Error('not trusted');
        return fake.parts.read();
      },
    });
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('replace 短くして'));
    expect(fake.told).toEqual([]);
  });

  it('tells Jarvis nothing when the marker never shows in the field', async () => {
    const fake = fakeField({ said: () => 0.9 });
    const line = new DictationLine({ ...fake.parts, read: async () => ({ app: 'Slack', pid: 41, text: '短くして' }) });
    await line.dictate('短くして', slack);
    await vi.waitFor(() => expect(fake.steps).toContain(`type ${MARKER}`));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.told).toEqual([]);
  });
});

describe('running a command the turn asks for', () => {
  const send: CommandRun = { id: 'send', kind: 'send', key: 'command-return' };

  it('takes the turn out of the field and presses the send key', async () => {
    const fake = fakeField({ runs: (turn) => (turn === '送信' ? send : null) });
    const line = new DictationLine(fake.parts);
    await line.dictate('あした行けます。', slack);
    expect(await line.dictate('送信', slack)).toBe('typed');
    await vi.waitFor(() => expect(fake.steps).toContain('key command-return'));
    expect(fake.steps.slice(-2)).toEqual(['replace あした行けます。', 'key command-return']);
    expect(fake.text()).toBe('あした行けます。');
    expect(fake.told).toEqual([]);
  });

  it('types a snippet in place of the turn', async () => {
    const fake = fakeField({ runs: () => ({ id: 'thanks', kind: 'snippet', text: 'よろしくお願いします。' }) });
    const line = new DictationLine(fake.parts);
    await line.dictate('締め', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('replace よろしくお願いします。'));
    expect(fake.text()).toBe('よろしくお願いします。');
    expect(fake.steps).not.toContain('type よろしくお願いします。');
  });

  it('puts a snippet in with its leading and repeated spaces as written', async () => {
    const fake = fakeField({
      runs: (turn) => (turn === 'sign off' ? { id: 'c-sign', kind: 'snippet', text: '  Best,   Yuito ' } : null),
    });
    const line = new DictationLine(fake.parts);
    await line.dictate('See you.', slack);
    await line.dictate('sign off', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('replace See you.  Best,   Yuito '));
    expect(fake.text()).toBe('See you.  Best,   Yuito ');
    expect(fake.told).toEqual([]);
  });

  it('changes nothing and marks the turn when the snippet cannot be put in', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = fakeField({ runs: () => ({ id: 'thanks', kind: 'snippet', text: 'よろしくお願いします。' }) });
    let replaces = 0;
    const line = new DictationLine({
      ...fake.parts,
      replace: async (pid, expected, next) => {
        replaces += 1;
        return replaces === 1 ? 'gone' : fake.parts.replace(pid, expected, next);
      },
    });
    await line.dictate('締め', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.text()).toBe(`締め${TYPED}`);
    expect(errors).toHaveBeenCalledWith('[jarvis] dictation command thanks (snippet) did not run');
    errors.mockRestore();
  });

  it('asks the wrapper to open a page or an app by the command’s id alone', async () => {
    const fake = fakeField({ runs: (turn) => (turn === 'カレンダー' ? { id: 'c-calendar', kind: 'url' } : null) });
    const line = new DictationLine(fake.parts);
    await line.dictate('今日の予定は。', slack);
    await line.dictate('カレンダー', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('run c-calendar'));
    expect(fake.text()).toBe('今日の予定は。');
  });

  it('finds the turn at the end after the app changes its case or spaces, and keeps what came before', async () => {
    expect(beforeTurn('Hi there. Send it  ', 'send it')).toBe('Hi there. ');
    expect(beforeTurn('あした行けます。送信', '送信')).toBe('あした行けます。');
    expect(beforeTurn('送信して', '送信')).toBeNull();
    expect(beforeTurn('送信', '')).toBeNull();
  });

  it('finds a turn the field holds in another Unicode form', () => {
    expect(beforeTurn('\u1100\u1161\u11a8', '\uac01')).toBe('');
    expect(beforeTurn('안녕 \u1100\u1161\u11a8', '\uac01')).toBe('안녕 ');
  });

  it('finds the turn quickly behind a long run of trailing spaces, and none followed by other words', () => {
    const started = performance.now();
    expect(beforeTurn(`Hi. Send it${' '.repeat(100_000)}`, 'send it')).toBe('Hi. ');
    expect(beforeTurn(' '.repeat(100_000), 'send it')).toBeNull();
    expect(beforeTurn(`Send it${' '.repeat(100_000)}`.repeat(3), 'send it')).toBe(
      `Send it${' '.repeat(100_000)}`.repeat(2),
    );
    expect(performance.now() - started).toBeLessThan(500);
    expect(beforeTurn(`Send it now${' '.repeat(100_000)}`, 'send it')).toBeNull();
    expect(beforeTurn(`Send it${' '.repeat(100_000)}.`, 'send it')).toBeNull();
  });

  it('runs nothing and marks the turn for Jarvis when a later turn was typed after it', async () => {
    let answer: (answer: CheckAnswer) => void = () => {};
    const fake = fakeField();
    const line = new DictationLine({
      ...fake.parts,
      check: (_app, turn) =>
        turn === '送信'
          ? new Promise<CheckAnswer>((resolve) => {
              answer = resolve;
            })
          : Promise.resolve({ marker: null }),
    });
    await line.dictate('送信', slack);
    await line.dictate('の件です', slack);
    answer({ marker: MARKER, p: 0.9, candidate: { name: '送信', confidence: 0.95 }, run: send });
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.steps).not.toContain('key command-return');
    expect(fake.text()).toBe(`送信の件です${TYPED}`);
    expect(fake.told[0]?.candidate).toEqual({ name: '送信', confidence: 0.95 });
  });

  it('runs nothing in another field focused during the check, even one ending with the turn, and marks the turn', async () => {
    const other = 99;
    let focused = slack.pid;
    const fake = fakeField({ runs: (turn) => (turn === '送信' ? send : null), focused: () => focused });
    const line = new DictationLine({
      ...fake.parts,
      check: (app, turn, before) => {
        fake.fields.set(other, '別の件です。送信');
        focused = other;
        return fake.parts.check(app, turn, before);
      },
    });
    await line.dictate('送信', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.steps.some((step) => step.startsWith('replace') || step.startsWith('key'))).toBe(false);
    expect(fake.text(slack.pid)).toBe('送信');
    expect(fake.text(other)).toBe(`別の件です。送信${TYPED}`);
    expect(fake.told[0]?.candidate).toEqual({ name: 'send', confidence: 0.9 });
  });

  it('puts the turn back and marks it for Jarvis when the send key cannot be pressed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = fakeField({ runs: (turn) => (turn === '送信' ? send : null) });
    const line = new DictationLine({
      ...fake.parts,
      pressKey: async (_pid, key) => {
        fake.steps.push(`key ${key} failed`);
        return false;
      },
    });
    await line.dictate('あした行けます。', slack);
    await line.dictate('送信', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.steps.slice(-6)).toEqual([
      'replace あした行けます。',
      'key command-return failed',
      'replace あした行けます。送信',
      `type ${MARKER}`,
      'tell',
      'ended',
    ]);
    expect(fake.told[0]?.candidate).toEqual({ name: 'send', confidence: 0.9 });
    expect(errors).toHaveBeenCalledWith('[jarvis] dictation command send (send) did not run');
    expect(String(errors.mock.calls)).not.toContain('あした');
    errors.mockRestore();
  });

  it('puts the turn back when the wrapper could not open the page, and leaves a field changed since', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = fakeField({ runs: (turn) => (turn === 'カレンダー' ? { id: 'c-calendar', kind: 'url' } : null) });
    const line = new DictationLine({ ...fake.parts, run: async () => false });
    await line.dictate('今日の予定は。', slack);
    await line.dictate('カレンダー', slack);
    await vi.waitFor(() => expect(fake.steps).toContain('ended'));
    expect(fake.text()).toBe(`今日の予定は。カレンダー${TYPED}`);
    expect(errors).toHaveBeenCalledWith('[jarvis] dictation command c-calendar (url) did not run');

    const edited = fakeField({ runs: () => ({ id: 'c-calendar', kind: 'url' }) });
    const editedLine = new DictationLine({
      ...edited.parts,
      run: async () => {
        edited.fields.set(slack.pid, '書き直した');
        return false;
      },
    });
    await editedLine.dictate('カレンダー', slack);
    await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(edited.text()).toBe('書き直した');
    expect(edited.told).toEqual([]);
    errors.mockRestore();
  });

  it('runs nothing when the field was edited or another app is in front', async () => {
    const edited = fakeField({ runs: () => send });
    const line = new DictationLine({
      ...edited.parts,
      read: async () => ({ app: 'Slack', pid: 41, text: '別の下書き' }),
    });
    await line.dictate('送信', slack);
    await vi.waitFor(() => expect(edited.steps).toContain('check 送信'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(edited.steps).toEqual(['type 送信', 'check 送信']);

    const moved = fakeField({ runs: () => send, front: () => mail.pid });
    await new DictationLine(moved.parts).dictate('送信', slack);
    await vi.waitFor(() => expect(moved.steps).toContain('check 送信'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(moved.steps).toEqual(['type 送信', 'check 送信']);
    expect(moved.text()).toBe('送信');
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
