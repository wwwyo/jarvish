import { describe, expect, it } from 'vitest';

import { KeyRecorder } from '../../app/key-recorder.ts';

describe('recording the dictation key', () => {
  it('records one modifier once it is let go', () => {
    const recorder = new KeyRecorder();
    expect(recorder.down('AltRight')).toBeNull();
    expect(recorder.up('AltRight')).toEqual({ keys: ['AltRight'] });
  });

  it('records modifiers held together once all of them are let go', () => {
    const recorder = new KeyRecorder();
    recorder.down('ControlLeft');
    recorder.down('AltLeft');
    expect(recorder.up('ControlLeft')).toBeNull();
    expect(recorder.up('AltLeft')).toEqual({ keys: ['ControlLeft', 'AltLeft'] });
  });

  it('refuses a key that is not a modifier, which would go on typing while held', () => {
    const recorder = new KeyRecorder();
    recorder.down('AltRight');
    expect(recorder.down('Space')).toBe('notModifier');
    expect(recorder.up('AltRight')).toBeNull();
  });

  it('refuses more than three modifiers, and stops on Esc', () => {
    const recorder = new KeyRecorder();
    recorder.down('ControlLeft');
    recorder.down('AltLeft');
    recorder.down('ShiftLeft');
    expect(recorder.down('MetaLeft')).toBe('tooMany');
    expect(new KeyRecorder().down('Escape')).toBe('cancel');
  });
});
