import { describe, expect, it } from 'vitest';

import { fetchInIframe, IFRAME, MAX_SAY, saidInIframe } from '../../app/frame-iframe.ts';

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

describe('a fetch a frame iframe asks for', () => {
  const asked = {
    id: '1',
    url: 'https://api.cloudflare.com/x',
    method: 'GET',
    headers: { accept: 'application/json' },
  };

  it('is passed on only in its shape', () => {
    expect(fetchInIframe({ [IFRAME.fetch]: asked })).toEqual(asked);
    expect(fetchInIframe({ [IFRAME.fetch]: { ...asked, method: 'POST', body: '{}' } })).toMatchObject({ body: '{}' });
    expect(fetchInIframe({ [IFRAME.fetch]: { ...asked, method: 'CONNECT' } })).toBeNull();
    expect(fetchInIframe({ [IFRAME.fetch]: { ...asked, headers: { a: 1 } } })).toBeNull();
    expect(fetchInIframe({ [IFRAME.fetch]: { ...asked, url: 'x'.repeat(5_000) } })).toBeNull();
    expect(fetchInIframe({ [IFRAME.fetch]: { ...asked, body: 7 } })).toBeNull();
    expect(fetchInIframe({ other: asked })).toBeNull();
    expect(fetchInIframe('text')).toBeNull();
  });
});
