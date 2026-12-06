import { describe, expect, it } from 'vitest';

import { FRAME, frameWorks, MAX_SAY, saidInFrame } from '../../app/visual-frame.ts';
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
    startedAt: null,
    endedAt: null,
    report: 'report',
    ends: 0,
    reported: false,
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
