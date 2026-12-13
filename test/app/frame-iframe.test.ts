import { describe, expect, it } from 'vitest';

import {
  errorsInIframe,
  fetchInIframe,
  IFRAME,
  iframeWorks,
  innermost,
  innermostFirst,
  MAX_IFRAME_ERROR,
  MAX_SAY,
  overlapping,
  readable,
  saidInIframe,
  shareBox,
} from '../../app/frame-iframe.ts';
import type { Work } from '../../src/work.ts';

function work(id: string, title: string): Work {
  return {
    id,
    title,
    task: 'secret task text',
    kind: 'session',
    state: 'running',
    resumeId: 'resume',
    steps: 2,
    total: 5,
    lastStep: '読んでいる',
    recentSteps: ['読んでいる'],
    startedAt: null,
    endedAt: null,
    report: 'report',
    ends: 0,
    reported: false,
    schedule: null,
  };
}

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

  it('gives the iframe each work newest first, without its task, report or resume id', () => {
    const works = new Map([
      ['00000001', work('00000001', '古い')],
      ['00000002', work('00000002', '新しい')],
    ]);
    expect(iframeWorks(works)).toEqual([
      {
        id: '00000002',
        title: '新しい',
        kind: 'session',
        state: 'running',
        steps: 2,
        total: 5,
        lastStep: '読んでいる',
      },
      { id: '00000001', title: '古い', kind: 'session', state: 'running', steps: 2, total: 5, lastStep: '読んでいる' },
    ]);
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

describe('errors a frame iframe reports', () => {
  it('passes on its error texts, trimmed, cut and at most ten', () => {
    expect(errorsInIframe({ [IFRAME.errors]: [' x is not defined (line 3) ', '', 7] })).toEqual([
      'x is not defined (line 3)',
    ]);
    expect(errorsInIframe({ [IFRAME.errors]: ['a'.repeat(MAX_IFRAME_ERROR + 50)] })?.[0]).toHaveLength(
      MAX_IFRAME_ERROR,
    );
    expect(errorsInIframe({ [IFRAME.errors]: Array.from({ length: 30 }, (_, i) => `e${i}`) })).toHaveLength(10);
    expect(errorsInIframe({ [IFRAME.errors]: [] })).toBeNull();
    expect(errorsInIframe({ [IFRAME.errors]: 'x' })).toBeNull();
    expect(errorsInIframe(null)).toBeNull();
  });
});

describe('innermostFirst', () => {
  it('puts the part nested deepest first, whatever its size', () => {
    const part = (ref: string, depth: number) => ({ ref, component: ref.toUpperCase(), text: ref, depth });
    expect(innermostFirst([part('card', 2), part('overflowing', 4), part('row', 3)]).map((it) => it.ref)).toEqual([
      'overflowing',
      'row',
      'card',
    ]);
    expect(innermostFirst([part('card', 2)])).toEqual([{ ref: 'card', component: 'CARD', text: 'card' }]);
  });
});

describe('readable', () => {
  const element = (text: string, closest: unknown, inner: string[] = []) =>
    ({
      closest: () => closest,
      cloneNode: () => ({
        querySelectorAll: () => inner.map((it) => ({ remove: () => (text = text.replace(it, '')) })),
        get textContent() {
          return text;
        },
      }),
    }) as unknown as Element;

  it('reads nothing when the element or one above it is hidden or secret', () => {
    expect(readable(element('非公開', {}))).toBe('');
  });

  it('reads the text without hidden parts inside', () => {
    expect(readable(element('見える 隠す', null, [' 隠す']))).toBe('見える');
  });
});

describe('the parts under a mark', () => {
  const part = (name: string, left: number, top: number, inside: string[] = []) => ({
    name,
    rect: { left, top, right: left + 10, bottom: top + 10 },
    element: { name, contains: (other: unknown) => inside.includes((other as { name: string }).name) },
  });

  it('takes a box of shares of the frame and nothing else', () => {
    expect(shareBox({ x: 0.1, y: 0.2, w: 0.3, h: 0 })).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0 });
    expect(shareBox({ x: 1.5, y: 0, w: 0, h: 0 })).toBeNull();
    expect(shareBox({ x: '0', y: 0, w: 0, h: 0 })).toBeNull();
  });

  it('gives the innermost parts the box touches', () => {
    const parts = [part('card', 0, 0, ['title', 'button']), part('title', 0, 0), part('button', 50, 50)];
    const under = overlapping(parts, { left: 5, top: 5, right: 20, bottom: 20 });
    expect(innermost(under).map((it) => it.name)).toEqual(['title']);
    expect(overlapping(parts, { left: 100, top: 100, right: 110, bottom: 110 })).toEqual([]);
  });
});
