import { own } from './tree.ts';

export interface KeyEvent {
  type: 'keyDown' | 'rawKeyDown' | 'keyUp';
  modifiers: number;
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
  commands?: string[];
}

const MODIFIERS: Record<string, number> = {
  alt: 1,
  option: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

interface Key {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED: Record<string, Key> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

const EDITING: Record<string, string> = {
  a: 'selectAll',
  c: 'copy',
  v: 'paste',
  x: 'cut',
  z: 'undo',
};

const META = 4;
const SHIFT = 8;
const PLAIN = ~SHIFT;

export function keyEvents(spec: string): KeyEvent[] | null {
  const parts = spec.split('+').map((part) => part.trim());
  const last = parts.pop();
  if (last === undefined || last === '') return null;
  let modifiers = 0;
  for (const part of parts) {
    const bit = own(MODIFIERS, part.toLowerCase());
    if (bit === undefined) return null;
    modifiers |= bit;
  }
  const key = keyOf(last, (modifiers & SHIFT) !== 0);
  if (!key) return null;
  const typing = key.text !== undefined && (modifiers & PLAIN) === 0;
  const down: KeyEvent = {
    type: typing ? 'keyDown' : 'rawKeyDown',
    modifiers,
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    ...(typing ? { text: key.text } : {}),
  };
  const command = modifiers === META ? own(EDITING, key.key.toLowerCase()) : undefined;
  if (modifiers === (META | SHIFT) && key.key.toLowerCase() === 'z') down.commands = ['redo'];
  else if (command) down.commands = [command];
  const up: KeyEvent = {
    type: 'keyUp',
    modifiers,
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
  };
  return [down, up];
}

function keyOf(name: string, shifted: boolean): Key | null {
  const named = own(NAMED, name.toLowerCase());
  if (named) return named;
  if ([...name].length !== 1) return null;
  if (/^[a-z]$/i.test(name)) {
    const upper = name.toUpperCase();
    const key = shifted ? upper : name.toLowerCase();
    return { key, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: key };
  }
  if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name };
  return { key: name, code: '', keyCode: 0, text: name };
}
