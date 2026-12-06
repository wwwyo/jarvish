import { describe, expect, it } from 'vitest';

import { daysAgo, factsMatching } from '../../app/memory-contents.ts';
import type { MemoryFact } from '../../app/wrapper.ts';

const fact = (name: string, kind: MemoryFact['kind'], text: string): MemoryFact => ({
  name,
  kind,
  text,
  strength: 1,
  lastUsed: '2026-12-06',
  said: [],
});

describe('the memory contents in the settings window', () => {
  it('counts the days since a fact was last used, and none for a fact without a day', () => {
    const now = new Date('2026-12-06T08:00:00');
    expect(daysAgo('2026-12-06', now)).toBe(0);
    expect(daysAgo('2026-12-03', now)).toBe(3);
    expect(daysAgo('2025-12-06', now)).toBe(365);
    expect(daysAgo('', now)).toBeNull();
  });

  it('keeps the facts of the kind picked that hold every word searched', () => {
    const facts = [
      fact('a', 'procedural', 'Reply in Japanese, briefly.'),
      fact('b', 'semantic', 'Home is Himeji.'),
      fact('c', 'episodic', 'Brought in the wiki on Dec 6.'),
    ];
    expect(factsMatching(facts, '', null)).toHaveLength(3);
    expect(factsMatching(facts, '', 'semantic').map(({ name }) => name)).toEqual(['b']);
    expect(factsMatching(facts, 'japanese  REPLY', null).map(({ name }) => name)).toEqual(['a']);
    expect(factsMatching(facts, 'himeji', 'episodic')).toEqual([]);
  });
});
