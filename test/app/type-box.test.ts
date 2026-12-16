import { describe, expect, it } from 'vitest';

import {
  closesOnKey,
  dropsLastImage,
  inTypeBox,
  refocusesOnClick,
  startsTyping,
  typedLooking,
  typedText,
} from '../../app/type-box.ts';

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
    expect(typedText('  https://example.com/a?b=1#c \n', null)).toBe('https://example.com/a?b=1#c');
  });

  it('keeps the lines inside what was typed', () => {
    expect(typedText('look at this\nhttps://example.com\n\n', null)).toBe('look at this\nhttps://example.com');
  });

  it('sends nothing for an empty box or only spaces', () => {
    expect(typedText('', null)).toBeNull();
    expect(typedText(' \n\t ', null)).toBeNull();
  });

  it('takes off the last image with Backspace only in an empty box', () => {
    expect(dropsLastImage('Backspace', '', 2)).toBe(true);
    expect(dropsLastImage('Backspace', 'a', 2)).toBe(false);
    expect(dropsLastImage('Backspace', '', 0)).toBe(false);
  });

  it('sends an empty box when images are attached', () => {
    expect(typedText(' ', null, 1)).toBe('');
    expect(typedText('', 'heard', 1)).toBeNull();
  });

  it('shows the words being heard in the box while the owner speaks, and what was typed again after', () => {
    expect(inTypeBox('', 'open the calendar')).toBe('open the calendar');
    expect(inTypeBox('half a sentence', 'open the calendar')).toBe('open the calendar');
    expect(inTypeBox('half a sentence', null)).toBe('half a sentence');
    expect(inTypeBox('', null)).toBe('');
  });

  it('leaves sending the words being heard to the voice, so Enter does not send them a second time', () => {
    expect(typedText('open the calendar', 'open the calendar')).toBeNull();
    expect(typedText('open the calendar', null)).toBe('open the calendar');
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

describe('what a typed message says the user looked at', () => {
  it('keeps the space part pointed at, and never where the pointer was in another app', () => {
    const now = { space: 'todo', card: null, pointed: null, pointer: null };
    const pointed = { space: 'todo', frame: 'list', parts: [{ text: 'Buy milk' }] };
    expect(typedLooking(now, { pointed, pointer: null })).toEqual({ ...now, pointed });
    expect(typedLooking(now, { pointed: null, pointer: { x: 640, y: 310 } })).toEqual(now);
  });
});
