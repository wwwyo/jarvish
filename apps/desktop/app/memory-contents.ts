import type { FactKind, MemoryFact } from './wrapper.ts';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export function daysAgo(day: string, now: Date): number | null {
  const found = DAY.exec(day);
  if (!found) return null;
  const then = Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - then) / DAY_MS));
}

export function factsMatching(facts: MemoryFact[], query: string, kind: FactKind | null): MemoryFact[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return facts.filter(
    (fact) => (kind === null || fact.kind === kind) && words.every((word) => fact.text.toLowerCase().includes(word)),
  );
}
