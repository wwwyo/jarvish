import { describe, expect, it } from 'vitest';

import {
  backspaces,
  cleared,
  linesAfter,
  linesBefore,
  screenLines,
  stillTyped,
  type TypedRow,
  typedRow,
} from '../../app/screen-turn.ts';
import { MAX_BACKSPACES } from '../../src/field.ts';

function found(before: string, after: string, turn: string): TypedRow {
  const at = typedRow(before, after, turn);
  if (at === null) throw new Error('no row with the turn');
  return at;
}

describe('a terminal’s screen', () => {
  it('reads with each line’s trailing spaces and the blank rows at the end gone', () => {
    expect(screenLines('$ ls   \r\na  b \r\n\n   \n')).toBe('$ ls\na  b');
  });
});

describe('finding the row the turn was typed on', () => {
  const shown = 'Last login: Mon\n~/src ❯ git status\nclean\n~/src ❯ \n\n\n';
  const screen = 'Last login: Mon\n~/src ❯ git status\nclean\n~/src ❯ 送信       \n\n\n';

  it('finds the row that reads as before with the turn put in, and what was around it', () => {
    const at = found(shown, screen, '送信');
    expect(at.screen.slice(at.start, at.end)).toBe('送信');
    expect(at.was).toBe('~/src ❯');
    expect(at.row).toBe('~/src ❯ 送信');
    expect(at.fromEnd).toBe(0);
    expect(at.clean).toBe(true);
  });

  it('finds nothing when nothing changed, or the changed row does not hold the turn', () => {
    expect(typedRow(shown, shown, '送信')).toBeNull();
    expect(typedRow(shown, screen, '取り消して')).toBeNull();
    expect(typedRow(shown, screen, '  ')).toBeNull();
    expect(typedRow(shown, shown.replace('~/src ❯ \n', '~/src ❯ 送\n'), '送信')).toBeNull();
  });

  it('is not misled by the turn’s words elsewhere on the screen, even inside other words', () => {
    const mail = 'To: sender@example.com\nsending now\n$ ';
    const at = found(mail, `${mail}Send`, 'Send');
    expect(at.row).toBe('$ Send');
    expect(at.clean).toBe(true);
    expect(found('$ echo 送信\n送信\n$', '$ echo 送信\n送信\n$ 送信', '送信').fromEnd).toBe(0);
  });

  it('finds the turn typed after the same words already on the line', () => {
    const at = found('$ Send', '$ SendSend', 'Send');
    expect(at.column).toBe(6);
    expect(at.clean).toBe(true);
  });

  it('finds the turn in other case or spacing, keeping a combining mark with its letter', () => {
    expect(found('~ ❯', '~ ❯ make it  shorter', 'Make it shorter').clean).toBe(true);
    const at = found('$ ', '$ がいい', 'がいい');
    expect(at.screen.slice(at.start, at.end)).toBe('がいい');
  });

  it('marks the turn as not clean when text follows it on its row that was not there before', () => {
    expect(found('~ ❯ ', '~ ❯ Sendmail -t ops', 'Send').clean).toBe(false);
    expect(found('~ ❯ git status', '~ ❯ git Sendstatus', 'Send').clean).toBe(false);
    expect(found('~ ❯            10:42', '~ ❯ Sendmail     10:42', 'Send').clean).toBe(false);
  });

  it('counts blank space the turn took up before a right-hand prompt or a box’s edge as clean', () => {
    expect(found('~ ❯                10:42', '~ ❯ 送信            10:42', '送信').clean).toBe(true);
    expect(found('╭──╮\n│ >          │\n╰──╯', '╭──╮\n│ > 送信      │\n╰──╯', '送信').clean).toBe(true);
  });

  it('finds no row for a turn that wrapped onto the next row', () => {
    expect(typedRow('$', '$ make it sh\norter', 'make it shorter')).toBeNull();
    expect(typedRow('╭─╮\n│ > │\n╰─╯', '╭─╮\n│ > make it sh│\n│ orter │\n╰─╯', 'make it shorter')).toBeNull();
  });

  it('finds no row when the rows under it changed too', () => {
    expect(typedRow('$\nstatus', '$ git\nstatus: typing', 'git')).toBeNull();
  });

  it('allows for the screen scrolling by lines at the top', () => {
    const at = found('old\n$ echo hi\nhi\n$', '$ echo hi\nhi\n$ 送信', '送信');
    expect(at.row).toBe('$ 送信');
    expect(at.screen.slice(at.start, at.end)).toBe('送信');
  });

  it('finds the row inside a full-screen app, above the rows under it', () => {
    const at = found('╭──╮\n│ >   │\n╰──╯\n? for help', '╭──╮\n│ > 送信│\n╰──╯\n? for help', '送信');
    expect(at.fromEnd).toBe(2);
    expect(at.below).toEqual(['╰──╯', '? for help']);
  });
});

describe('checking the screen again before Backspace', () => {
  const typed = found('$ echo hi\nhi\n$', '$ echo hi\nhi\n$ 送信', '送信');

  it('holds while the row and the rows under it are as they were typed, wherever the top scrolled', () => {
    expect(stillTyped('$ echo hi\nhi\n$ 送信  ', typed)?.start).toBe(typed.start);
    const scrolled = stillTyped('hi\n$ 送信', typed);
    expect(scrolled?.screen.slice(scrolled.start, scrolled.end)).toBe('送信');
  });

  it('stops when something was typed after the turn, the line changed or lines came under it', () => {
    expect(stillTyped('$ echo hi\nhi\n$ 送信の件', typed)).toBeNull();
    expect(stillTyped('$ echo hi\nhi\n$ 送信\nhello', typed)).toBeNull();
    expect(stillTyped('$ echo hi\nhi\n$ git 送信', typed)).toBeNull();
  });

  it('counts the turn as gone only when its row reads as before it was typed', () => {
    expect(cleared('$ echo hi\nhi\n$', typed)).toBe(true);
    expect(cleared('$ echo hi\nhi\n$ 送', typed)).toBe(false);
    expect(cleared('$ echo hi\nhi\n$ \nnext', typed)).toBe(false);
    const boxed = found('╭──╮\n│ >         │\n╰──╯', '╭──╮\n│ > 送信    │\n╰──╯', '送信');
    expect(cleared('╭──╮\n│ >         │\n╰──╯', boxed)).toBe(true);
    expect(cleared('╭──╮\n│ > \n╰──╯', boxed)).toBe(false);
  });

  it('never counts a suggestion left on the row as gone', () => {
    const suggested = found('~ ❯', '~ ❯ Sendmail -t ops', 'Send');
    expect(cleared('~ ❯ mail -t ops', suggested)).toBe(false);
    expect(cleared('~ ❯', suggested)).toBe(true);
  });
});

describe('the screen lines around the turn', () => {
  const screen = 'one\ntwo\nthree\n$ 送信\nafter\nmore';
  const at = { start: screen.indexOf('送信'), end: screen.indexOf('送信') + 2 };

  it('takes whole lines before it up to the limit, with the start of its own line', () => {
    expect(linesBefore(screen, at.start, 1_000)).toBe('one\ntwo\nthree\n$ ');
    expect(linesBefore(screen, at.start, 9)).toBe('three\n$ ');
    expect(linesBefore(screen, at.start, 2)).toBe('$ ');
    expect(linesBefore(screen, at.start, 1)).toBe(' ');
  });

  it('takes whole lines after it up to the limit', () => {
    expect(linesAfter(screen, at.end, 1_000)).toBe('\nafter\nmore');
    expect(linesAfter(screen, at.end, 8)).toBe('\nafter');
    expect(linesAfter('$ 送信 😀😀', 4, 2)).toBe(' ');
  });

  it('never cuts a character in two', () => {
    const wide = `${'😀'.repeat(10)}送信`;
    const before = linesBefore(wide, wide.indexOf('送信'), 5);
    expect(before).toBe('😀😀');
  });
});

describe('how many times Backspace takes the turn out', () => {
  it('presses it once for each character typed, wide or not', () => {
    expect(backspaces('送信')).toBe(2);
    expect(backspaces('make it shorter')).toBe(15);
    expect(backspaces('𠮷野家')).toBe(3);
  });

  it('presses nothing when a character is made of several code points, which editors delete differently', () => {
    expect(backspaces('が')).toBeNull();
    expect(backspaces('👍🏽')).toBeNull();
    expect(backspaces('❤️')).toBeNull();
  });

  it('presses nothing for a control character, an empty turn or more than a turn holds', () => {
    expect(backspaces('a\u001bb')).toBeNull();
    expect(backspaces('')).toBeNull();
    expect(backspaces('a'.repeat(MAX_BACKSPACES))).toBe(MAX_BACKSPACES);
    expect(backspaces('a'.repeat(MAX_BACKSPACES + 1))).toBeNull();
  });
});
