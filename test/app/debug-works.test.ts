import { describe, expect, it } from 'vitest';

import { workMeta } from '../../app/DebugWorks.tsx';
import { messagesFor } from '../../app/i18n/index.ts';
import type { DebugWork } from '../../app/wrapper.ts';

const work: DebugWork = {
  id: 'aaaaaaaa',
  title: 'Bring in notes',
  kind: 'import',
  state: 'running',
  steps: 2,
  total: 5,
  recentSteps: ['notes/a.md', 'notes/b.md'],
  startedAt: new Date(2026, 11, 7, 9, 5).toISOString(),
  endedAt: null,
  task: 'Bring in ~/notes.',
  report: '',
};

describe("the Debug section's list of work", () => {
  it('says which work it is, what kind, how far it got and when it started, in the language picked', () => {
    const now = new Date(2026, 11, 7, 20, 0);
    expect(workMeta(work, messagesFor('en'), now)).toBe('aaaaaaaa · Bringing in · 2 of 5 steps · 9:05');
    expect(workMeta({ ...work, kind: 'dreaming', total: null, steps: 1 }, messagesFor('en'), now)).toBe(
      'aaaaaaaa · Dreaming · 1 step · 9:05',
    );
    expect(workMeta({ ...work, startedAt: null }, messagesFor('ja'), now)).toBe('aaaaaaaa · 取り込み · 2 / 5 手順');
  });
});
