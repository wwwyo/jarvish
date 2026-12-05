import { describe, expect, it } from 'vitest';

import { closesOnKey, refocusesOnClick, startsTyping, typedText } from '../../app/type-box.ts';

/** An element stand-in: matches a selector when it names one of `parts`. */
function element(...parts: string[]) {
  return { closest: (selector: string) => (selector.split(', ').some((part) => parts.includes(part)) ? {} : null) };
}

describe('the box in the open card', () => {
  it('gets Jarvis ready once, when the owner starts typing', () => {
    expect(startsTyping('', 'h')).toBe(true);
    expect(startsTyping('  ', 'こ')).toBe(true);
    expect(startsTyping('h', 'he')).toBe(false);
    expect(startsTyping('hello', '')).toBe(false);
    expect(startsTyping('', ' ')).toBe(false);
  });

  it('sends a pasted link as it is, without the spaces and blank lines around it', () => {
    expect(typedText('  https://example.com/a?b=1#c \n')).toBe('https://example.com/a?b=1#c');
  });

  it('keeps the lines inside what was typed', () => {
    expect(typedText('look at this\nhttps://example.com\n\n')).toBe('look at this\nhttps://example.com');
  });

  it('sends nothing for an empty box or only spaces', () => {
    expect(typedText('')).toBeNull();
    expect(typedText(' \n\t ')).toBeNull();
  });

  it('closes the card on Escape, but not when Escape only ends a Japanese conversion', () => {
    expect(closesOnKey('Escape', false)).toBe(true);
    expect(closesOnKey('Escape', true)).toBe(false);
    expect(closesOnKey('Enter', false)).toBe(false);
    expect(closesOnKey('v', false)).toBe(false);
  });

  it('takes the keys back after a click on the conversation', () => {
    expect(refocusesOnClick(element(), '')).toBe(true);
    expect(refocusesOnClick(null, '')).toBe(true);
  });

  it('leaves a click on a button, a link or the box itself as it is, and words chosen to copy', () => {
    expect(refocusesOnClick(element('button'), '')).toBe(false);
    expect(refocusesOnClick(element('a'), '')).toBe(false);
    expect(refocusesOnClick(element('textarea'), '')).toBe(false);
    expect(refocusesOnClick(element(), 'https://example.com')).toBe(false);
  });
});
