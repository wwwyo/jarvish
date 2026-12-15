import { describe, expect, it } from 'vitest';

import { keyEvents } from '../../extension/keys.ts';

describe('the keys Jarvis presses in a page', () => {
  it('types Enter and plain letters as text, and releases each key', () => {
    expect(keyEvents('Enter')).toEqual([
      { type: 'keyDown', modifiers: 0, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
      { type: 'keyUp', modifiers: 0, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
    ]);
    expect(keyEvents('a')?.[0]).toMatchObject({ type: 'keyDown', key: 'a', code: 'KeyA', text: 'a' });
    expect(keyEvents('shift+a')?.[0]).toMatchObject({ type: 'keyDown', modifiers: 8, key: 'A', text: 'A' });
  });

  it('sends shortcuts without text, with the editing command macOS needs', () => {
    expect(keyEvents('cmd+a')?.[0]).toEqual({
      type: 'rawKeyDown',
      modifiers: 4,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      commands: ['selectAll'],
    });
    expect(keyEvents('Meta+Shift+Z')?.[0]?.commands).toEqual(['redo']);
    expect(keyEvents('Control+Shift+K')?.[0]).toMatchObject({ type: 'rawKeyDown', modifiers: 10, key: 'K' });
    expect(keyEvents('ctrl+k')?.[0]?.commands).toBeUndefined();
    expect(keyEvents('Tab')?.[0]).toMatchObject({ type: 'rawKeyDown', key: 'Tab' });
  });

  it('refuses keys it does not know', () => {
    expect(keyEvents('hyper+a')).toBeNull();
    expect(keyEvents('F13')).toBeNull();
    expect(keyEvents('cmd+')).toBeNull();
    expect(keyEvents('constructor')).toBeNull();
    expect(keyEvents('constructor+a')).toBeNull();
    expect(keyEvents('cmd+toString')).toBeNull();
  });
});
