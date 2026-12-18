import { describe, expect, it } from 'vitest';

import { IFRAME, MAX_SAY, saidInIframe } from '../app/frame-iframe.ts';

describe('what a frame iframe may send and get', () => {
  it('passes words on only after a press, trimmed and not too long', () => {
    expect(saidInIframe({ [IFRAME.say]: ' はい ' }, true)).toBe('はい');
    expect(saidInIframe({ [IFRAME.say]: 'はい' }, false)).toBeNull();
    expect(saidInIframe({ [IFRAME.say]: '  ' }, true)).toBeNull();
    expect(saidInIframe({ [IFRAME.say]: 'a'.repeat(MAX_SAY + 1) }, true)).toBeNull();
    expect(saidInIframe({ [IFRAME.say]: 3 }, true)).toBeNull();
    expect(saidInIframe('はい', true)).toBeNull();
    expect(saidInIframe(null, true)).toBeNull();
  });
});
