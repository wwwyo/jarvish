import { describe, expect, it } from 'vitest';

import {
  errorsInFrame,
  fetchInFrame,
  FRAME,
  frameWorks,
  MAX_FRAME_ERROR,
  MAX_SAY,
  saidInFrame,
} from '../../app/visual-frame.ts';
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

describe('what a visual frame may send and get', () => {
  it('passes words on only after a press, trimmed and not too long', () => {
    expect(saidInFrame({ [FRAME.say]: ' はい ' }, true)).toBe('はい');
    expect(saidInFrame({ [FRAME.say]: 'はい' }, false)).toBeNull();
    expect(saidInFrame({ [FRAME.say]: '  ' }, true)).toBeNull();
    expect(saidInFrame({ [FRAME.say]: 'a'.repeat(MAX_SAY + 1) }, true)).toBeNull();
    expect(saidInFrame({ [FRAME.say]: 3 }, true)).toBeNull();
    expect(saidInFrame('はい', true)).toBeNull();
    expect(saidInFrame(null, true)).toBeNull();
  });

  it('gives the frame each work newest first, without its task, report or resume id', () => {
    const works = new Map([
      ['00000001', work('00000001', '古い')],
      ['00000002', work('00000002', '新しい')],
    ]);
    expect(frameWorks(works)).toEqual([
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

describe('a fetch a visual frame asks for', () => {
  const asked = {
    id: '1',
    url: 'https://api.cloudflare.com/x',
    method: 'GET',
    headers: { accept: 'application/json' },
  };

  it('is passed on only in its shape', () => {
    expect(fetchInFrame({ [FRAME.fetch]: asked })).toEqual(asked);
    expect(fetchInFrame({ [FRAME.fetch]: { ...asked, method: 'POST', body: '{}' } })).toMatchObject({ body: '{}' });
    expect(fetchInFrame({ [FRAME.fetch]: { ...asked, method: 'CONNECT' } })).toBeNull();
    expect(fetchInFrame({ [FRAME.fetch]: { ...asked, headers: { a: 1 } } })).toBeNull();
    expect(fetchInFrame({ [FRAME.fetch]: { ...asked, url: 'x'.repeat(5_000) } })).toBeNull();
    expect(fetchInFrame({ [FRAME.fetch]: { ...asked, body: 7 } })).toBeNull();
    expect(fetchInFrame({ other: asked })).toBeNull();
    expect(fetchInFrame('text')).toBeNull();
  });
});

describe('errors a visual frame reports', () => {
  it('passes on its error texts, trimmed, cut and at most ten', () => {
    expect(errorsInFrame({ [FRAME.errors]: [' x is not defined (line 3) ', '', 7] })).toEqual([
      'x is not defined (line 3)',
    ]);
    expect(errorsInFrame({ [FRAME.errors]: ['a'.repeat(MAX_FRAME_ERROR + 50)] })?.[0]).toHaveLength(MAX_FRAME_ERROR);
    expect(errorsInFrame({ [FRAME.errors]: Array.from({ length: 30 }, (_, i) => `e${i}`) })).toHaveLength(10);
    expect(errorsInFrame({ [FRAME.errors]: [] })).toBeNull();
    expect(errorsInFrame({ [FRAME.errors]: 'x' })).toBeNull();
    expect(errorsInFrame(null)).toBeNull();
  });
});
