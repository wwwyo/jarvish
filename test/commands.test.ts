import { describe, expect, it } from 'vitest';

import { checkCommands, type Command, defaultCommands, MAX_COMMANDS, NO_COMMAND } from '../src/commands.ts';

const SEND: Command = {
  id: 'send',
  name: '送信',
  description: '入力欄の文を送る',
  on: true,
  action: { kind: 'send', key: 'return' },
};

function custom(change: Partial<Command> = {}): Command {
  return {
    id: 'c1',
    name: 'カレンダー',
    description: '予定を見たいとき',
    on: true,
    action: { kind: 'url', url: 'https://calendar.google.com/' },
    ...change,
  };
}

function problem(input: unknown): string | null {
  const checked = checkCommands(input);
  return checked.ok ? null : checked.problem;
}

describe('the dictation commands', () => {
  it('starts with the built-in send alone, on, sent with Enter', () => {
    const list = defaultCommands({ name: 'Send', description: 'Send what is in the field' });
    expect(list).toEqual([
      {
        id: 'send',
        name: 'Send',
        description: 'Send what is in the field',
        on: true,
        action: { kind: 'send', key: 'return' },
      },
    ]);
    expect(checkCommands(list)).toEqual({ ok: true, commands: list });
  });

  it('keeps a list with the built-in and commands that open a page, open an app or type a line', () => {
    const list = [
      { ...SEND, name: ' 送って ', on: false, action: { kind: 'send', key: 'command-return' } },
      custom(),
      custom({ id: 'c2', name: 'Slack', action: { kind: 'app', app: 'com.tinyspeck.slackmacgap' } }),
      custom({
        id: 'c3',
        name: '署名',
        description: '',
        action: { kind: 'snippet', text: '  よろしくお願いします。' },
      }),
    ];
    const checked = checkCommands(list);
    expect(checked.ok && checked.commands.map((command) => command.name)).toEqual([
      '送って',
      'カレンダー',
      'Slack',
      '署名',
    ]);
    expect(checked.ok && checked.commands[3]?.action).toEqual({ kind: 'snippet', text: '  よろしくお願いします。' });
  });

  it('refuses a list without the built-in send, or with a second command that sends', () => {
    expect(problem([custom()])).toBe('missing-send');
    expect(problem([{ ...SEND, id: 'other' }])).toBe('missing-send');
    expect(problem([SEND, { ...SEND, id: 'again', name: 'もう一つ' }])).toBe('missing-send');
    expect(problem([{ ...SEND, action: { kind: 'url', url: 'https://example.com' } }])).toBe('missing-send');
  });

  it('refuses two commands whose names read the same', () => {
    expect(problem([SEND, custom({ name: 'Slack' }), custom({ id: 'c2', name: ' ｓｌａｃｋ ' })])).toBe(
      'duplicate-name',
    );
    expect(problem([SEND, custom(), custom({ name: '別の名前' })])).toBe('duplicate-id');
  });

  it('refuses the id that stands for no command', () => {
    expect(problem([SEND, custom({ id: NO_COMMAND })])).toBe('reserved-id');
    expect(problem([SEND, custom({ id: 'None' })])).toBeNull();
  });

  it('opens only http and https pages', () => {
    expect(problem([SEND, custom({ action: { kind: 'url', url: 'http://localhost:3000/' } })])).toBeNull();
    for (const url of [
      'file:///etc/hosts',
      'javascript:alert(1)',
      'example.com',
      `https://a.com/${'x'.repeat(2_000)}`,
    ]) {
      expect(problem([SEND, custom({ action: { kind: 'url', url } })]), url).toBe('bad-url');
    }
  });

  it('types one line, and names an app without a slash', () => {
    expect(problem([SEND, custom({ action: { kind: 'snippet', text: '一行目\n二行目' } })])).toBe('bad-snippet');
    expect(problem([SEND, custom({ action: { kind: 'snippet', text: '   ' } })])).toBe('bad-snippet');
    expect(problem([SEND, custom({ action: { kind: 'app', app: '/Applications/Slack.app' } })])).toBe('bad-app');
  });

  it('refuses a name that is empty or more than one line, and a list that is too long', () => {
    expect(problem([SEND, custom({ name: '  ' })])).toBe('bad-name');
    expect(problem([SEND, custom({ name: 'a\nb' })])).toBe('bad-name');
    expect(problem([SEND, custom({ description: 'x'.repeat(301) })])).toBe('bad-description');
    const many = Array.from({ length: MAX_COMMANDS }, (_, n) => custom({ id: `c${n}`, name: `n${n}` }));
    expect(problem([SEND, ...many])).toBe('too-many');
    expect(problem('not a list')).toBe('bad-list');
  });
});
