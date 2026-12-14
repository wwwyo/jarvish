import { describe, expect, it } from 'vitest';

import {
  backspaces,
  cleared,
  findOnScreen,
  linesAfter,
  linesBefore,
  type OnScreen,
  sameSpot,
  screenLines,
} from '../../app/screen-turn.ts';
import { MAX_BACKSPACES } from '../../src/field.ts';

function found(text: string, turn: string): OnScreen {
  const at = findOnScreen(text, turn);
  if (typeof at === 'string') throw new Error(`not found once: ${at}`);
  return at;
}

describe('a terminal’s screen', () => {
  it('reads with each line’s trailing spaces and the blank rows at the end gone', () => {
    expect(screenLines('$ ls   \r\na  b \r\n\n   \n')).toBe('$ ls\na  b');
  });
});

describe('finding the typed turn on the screen', () => {
  const screen = 'Last login: Mon\n~/src ❯ git status\nclean\n~/src ❯ 送信       \n\n\n';

  it('finds a turn shown once, with the line before it and what follows', () => {
    const at = found(screen, '送信');
    expect(at.screen.slice(at.start, at.end)).toBe('送信');
    expect(at.row).toBe(3);
    expect(at.head).toBe('~/src ❯ ');
    expect(at.rest).toBe('');
  });

  it('finds nothing in a screen without it, and gives up when it is shown twice', () => {
    expect(findOnScreen(screen, '取り消して')).toBe('missing');
    expect(findOnScreen(`${screen}送信`, '送信')).toBe('many');
    expect(findOnScreen('ababa', 'aba')).toBe('many');
    expect(findOnScreen(screen, '  ')).toBe('missing');
  });

  it('finds a turn the terminal wrapped onto the next row, or showed in other case', () => {
    const at = found('~ ❯ make it  sho\nrter\nnext', 'Make it shorter');
    expect(at.head).toBe('~ ❯ ');
    expect(at.rest).toBe('\nnext');
    expect(at.row).toBe(0);
  });

  it('keeps a combining mark with its letter', () => {
    const at = found('$ がいい', 'が');
    expect(at.screen.slice(at.start, at.end)).toBe('が');
  });
});

describe('checking the screen again before Backspace', () => {
  const typed = found('$ echo hi\nhi\n$ 送信', '送信');

  it('holds while the turn is where it was with nothing after it', () => {
    expect(sameSpot(typed, found('$ echo hi\nhi\n$ 送信  ', '送信'))).toBe(true);
  });

  it('stops when something was typed after the turn, the line changed or the screen scrolled', () => {
    expect(sameSpot(typed, found('$ echo hi\nhi\n$ 送信の件', '送信'))).toBe(false);
    expect(sameSpot(typed, found('$ echo hi\nhi\n$ 送信\nhello', '送信'))).toBe(false);
    expect(sameSpot(typed, found('$ echo hi\nhi\n$ git 送信', '送信'))).toBe(false);
    expect(sameSpot(typed, found('hi\n$ 送信', '送信'))).toBe(false);
  });

  it('counts the turn as gone only when its row reads as before it was typed', () => {
    expect(cleared('$ echo hi\nhi\n$', typed)).toBe(true);
    expect(cleared('$ echo hi\nhi\n$ 送', typed)).toBe(false);
    const boxed = found('╭──╮\n│ > 送信    │\n╰──╯', '送信');
    expect(cleared('╭──╮\n│ >         │\n╰──╯', boxed)).toBe(true);
    expect(cleared('╭──╮\n│ > \n╰──╯', boxed)).toBe(false);
  });
});

describe('the screen lines around the turn', () => {
  const screen = 'one\ntwo\nthree\n$ 送信\nafter\nmore';
  const at = found(screen, '送信');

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
