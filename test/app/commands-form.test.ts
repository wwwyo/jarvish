import { describe, expect, it } from 'vitest';

import {
  BLANK_DRAFT,
  commandOf,
  draftOf,
  draftReady,
  switched,
  withCommand,
  withoutCommand,
} from '../../app/commands-form.ts';
import { checkCommands, type Command } from '../../src/commands.ts';

const SEND: Command = { id: 'send', name: '送信', description: '', on: true, action: { kind: 'send', key: 'return' } };
const PAGE: Command = {
  id: 'p1',
  name: 'カレンダー',
  description: '予定を見たいとき',
  on: true,
  action: { kind: 'url', url: 'https://calendar.google.com/' },
};

describe('the commands form in the settings window', () => {
  it('adds a command from what was typed, and the list it saves passes the check', () => {
    const draft = {
      ...BLANK_DRAFT,
      name: ' Slack ',
      description: ' 連絡したいとき ',
      kind: 'app' as const,
      value: ' Slack ',
    };
    expect(draftReady(draft, false)).toBe(true);
    const added = withCommand([SEND], commandOf(draft, { id: 'a1', on: true }));
    expect(added).toEqual([
      SEND,
      { id: 'a1', name: 'Slack', description: '連絡したいとき', on: true, action: { kind: 'app', app: 'Slack' } },
    ]);
    expect(checkCommands(added).ok).toBe(true);
  });

  it('edits a command in place, keeping its id and whether it is on', () => {
    const off = { ...PAGE, on: false };
    const draft = { ...draftOf(off), kind: 'snippet' as const, value: 'よろしくお願いします。' };
    expect(withCommand([SEND, off], commandOf(draft, off))).toEqual([
      SEND,
      { ...off, action: { kind: 'snippet', text: 'よろしくお願いします。' } },
    ]);
  });

  it('changes only the key of the built-in send, and never removes it', () => {
    const draft = { ...draftOf(SEND), name: '送って', key: 'command-return' as const };
    expect(draftReady({ ...draft, value: '' }, true)).toBe(true);
    expect(commandOf(draft, SEND)).toEqual({
      ...SEND,
      name: '送って',
      action: { kind: 'send', key: 'command-return' },
    });
    expect(withoutCommand([SEND, PAGE], 'send')).toEqual([SEND, PAGE]);
    expect(withoutCommand([SEND, PAGE], 'p1')).toEqual([SEND]);
  });

  it('waits for a name and what the command does before it can be saved', () => {
    expect(draftReady(BLANK_DRAFT, false)).toBe(false);
    expect(draftReady({ ...BLANK_DRAFT, name: 'カレンダー' }, false)).toBe(false);
    expect(draftReady({ ...BLANK_DRAFT, value: 'https://a.com' }, false)).toBe(false);
  });

  it('turns one command off and leaves the rest as they were', () => {
    expect(switched([SEND, PAGE], 'send', false)).toEqual([{ ...SEND, on: false }, PAGE]);
  });
});
