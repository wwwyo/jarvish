import type { CommandRun } from '@meow/server/voice-commands.ts';
import type { SendKey } from '@meow/shared/commands.ts';
import { describe, expect, it, vi } from 'vitest';

import { DictationLine, heardIntoField, type LineParts } from '../app/dictation-line.ts';
import { type Destination, type FieldDestination, MEOW } from '../app/dictation.ts';

const slack: FieldDestination = { kind: 'field', app: 'Slack', pid: 41, terminal: false };
const mail: FieldDestination = { kind: 'field', app: 'Mail', pid: 43, terminal: false };

function fakeLine(run: CommandRun | null = null, works = true) {
  const steps: string[] = [];
  let clock = 0;
  const parts: LineParts = {
    now: () => clock,
    type: async (pid, text) => {
      steps.push(`type ${pid} ${text}`);
      return works;
    },
    pressKey: async (pid: number, key: SendKey) => {
      steps.push(`press ${pid} ${key}`);
      return works;
    },
    check: async (said) => {
      steps.push(`check ${said}`);
      clock += 300;
      return run;
    },
    open: async (id) => {
      steps.push(`open ${id}`);
      clock += 40;
      return works;
    },
  };
  return { line: new DictationLine(parts), steps };
}

describe('dictating while the key is held', () => {
  it('types each turn as said, with fillers dropped, in the order heard, and checks nothing', async () => {
    const { line, steps } = fakeLine();
    const first = line.dictate('えーと、明日行きます', slack);
    const second = line.dictate('よろしく', mail);
    expect(await first).toBe('typed');
    expect(await second).toBe('typed');
    expect(steps).toEqual(['type 41 明日行きます', 'type 43 よろしく']);
  });
});

describe('a voice command said to Meow', () => {
  it('presses the send key in the app last dictated into', async () => {
    const { line, steps } = fakeLine({ id: 'send', kind: 'send', key: 'command-return' });
    await line.dictate('明日行きます', slack);
    expect(await line.command('送信')).not.toBeNull();
    expect(steps).toEqual(['type 41 明日行きます', 'check 送信', 'press 41 command-return']);
  });

  it('types a snippet as written into the app last dictated into', async () => {
    const { line, steps } = fakeLine({ id: 'c-thanks', kind: 'snippet', text: '  よろしく  お願いします。' });
    await line.dictate('明日行きます', mail);
    expect(await line.command('締め')).not.toBeNull();
    expect(steps.at(-1)).toBe('type 43   よろしく  お願いします。');
  });

  it('opens a page or an app by the command’s id alone, dictated or not', async () => {
    const { line, steps } = fakeLine({ id: 'c-calendar', kind: 'url' });
    expect(await line.command('カレンダー')).toEqual({ checked: 300, ran: 40 });
    expect(steps).toEqual(['check カレンダー', 'open c-calendar']);
  });

  it('leaves the turn to Meow when it asks for no command, or the check fails', async () => {
    expect(await fakeLine(null).line.command('明日の予定は')).toBeNull();
    const failing = new DictationLine({
      type: async () => true,
      pressKey: async () => true,
      open: async () => true,
      check: async () => {
        throw new Error('offline');
      },
    });
    expect(await failing.command('送信')).toBeNull();
  });

  it('leaves the turn to Meow when nothing was dictated yet, or the app is no longer in front', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fresh = fakeLine({ id: 'send', kind: 'send', key: 'return' });
    expect(await fresh.line.command('送信')).toBeNull();
    expect(fresh.steps).toEqual(['check 送信']);
    const moved = fakeLine({ id: 'send', kind: 'send', key: 'return' }, false);
    await moved.line.dictate('明日行きます', slack);
    expect(await moved.line.command('送信')).toBeNull();
    expect(errors.mock.calls.map((call) => call.join(' '))).toEqual([
      '[meow] voice command send (send) did not run',
      '[meow] voice command send (send) did not run',
    ]);
    errors.mockRestore();
  });
});

describe('where a heard turn goes', () => {
  const password: Destination = { kind: 'secure', app: 'Safari' };

  it('reaches the line only for another app held to while dictation is on', async () => {
    const { line, steps } = fakeLine();
    expect(heardIntoField('短くして', null, true, line)).toBe(false);
    expect(heardIntoField('短くして', MEOW, true, line)).toBe(false);
    expect(heardIntoField('短くして', slack, false, line)).toBe(false);
    expect(heardIntoField('短くして', password, true, line)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(steps).toEqual([]);
    expect(heardIntoField('短くして', slack, true, line)).toBe(true);
    await vi.waitFor(() => expect(steps).toEqual(['type 41 短くして']));
  });
});
