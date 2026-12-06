import { daysBetween, type Fact, FACT_NAME, formatFact, isKind, type Kind, KINDS } from './fact.ts';
import { AGAIN, EASY, GOOD, HARD, initial, review } from './fsrs.ts';
import { type Memory, MEMORY_MAX_CHARS, noteLength, PlanRefused } from './memory.ts';

export interface NightPlan {
  used?: string[];
  overwrite?: { name: string; text: string; kind?: Kind; source?: string[] }[];
  add?: { name?: string; text: string; kind: Kind; source: string[]; keep?: boolean }[];
  memory?: string;
}

export interface NightResult {
  graded: number;
  overwritten: number;
  added: string[];
}

export interface NightOptions {
  day?: string;
  read?: () => string[];
  files?: Record<string, string>;
  imported?: string;
}

export function applyNight(memory: Memory, plan: NightPlan, options: NightOptions = {}): NightResult {
  const { day = memory.today(), read = () => [], files = {}, imported } = options;
  return memory.locked(() => applyLocked(memory, plan, day, read(), files, imported));
}

function applyLocked(
  memory: Memory,
  plan: NightPlan,
  day: string,
  read: string[],
  files: Record<string, string>,
  imported: string | undefined,
): NightResult {
  const known = new Map(memory.facts().map((fact) => [fact.name, fact]));
  const find = (name: string): Fact => {
    const fact = known.get(name);
    if (!fact) throw new PlanRefused(`no such fact: ${name}`);
    return fact;
  };
  if (plan.memory !== undefined && noteLength(plan.memory) > MEMORY_MAX_CHARS) {
    throw new PlanRefused(`MEMORY.md holds at most ${MEMORY_MAX_CHARS} characters`);
  }
  for (const name of [...(plan.used ?? []), ...(plan.overwrite ?? []).map((o) => o.name)]) find(name);
  const rewritten = new Set<string>();
  for (const change of plan.overwrite ?? []) {
    if (rewritten.has(change.name)) throw new PlanRefused(`fact ${change.name} is overwritten twice`);
    rewritten.add(change.name);
    if (change.kind !== undefined) checkKind(change.kind);
    checkSources(change.source);
  }
  const named = new Set<string>();
  for (const fresh of plan.add ?? []) {
    if (fresh.name !== undefined) {
      if (!FACT_NAME.test(fresh.name) || known.has(fresh.name) || named.has(fresh.name)) {
        throw new PlanRefused(`cannot add fact ${fresh.name}`);
      }
      named.add(fresh.name);
    }
    checkKind(fresh.kind);
    checkSources(fresh.source);
  }

  const writes: [string, string][] = [];
  const writeFact = (fact: Fact) => writes.push([`facts/${fact.name}`, formatFact(fact)]);
  const overwritten = new Set((plan.overwrite ?? []).map((o) => o.name));
  let graded = 0;
  for (const name of new Set(plan.used ?? [])) {
    if (overwritten.has(name)) continue;
    const fact = find(name);
    writeFact({
      ...fact,
      ...review(fact, daysBetween(fact.lastUsed, day), GOOD),
      lastUsed: later(fact.lastUsed, day),
    });
    graded++;
  }
  const used = new Set(plan.used ?? []);
  for (const name of new Set(read)) {
    const fact = known.get(name);
    if (!fact || used.has(name) || overwritten.has(name)) continue;
    writeFact({
      ...fact,
      ...review(fact, daysBetween(fact.lastUsed, day), HARD),
      lastUsed: later(fact.lastUsed, day),
    });
    graded++;
  }
  for (const change of plan.overwrite ?? []) {
    const fact = find(change.name);
    const rewrite = {
      ...fact,
      text: change.text,
      kind: change.kind ?? fact.kind,
      source: [...new Set([...fact.source, ...(change.source ?? [])])],
    };
    if (imported !== undefined) {
      writeFact(rewrite);
      continue;
    }
    writeFact({
      ...rewrite,
      ...review(fact, daysBetween(fact.lastUsed, day), AGAIN),
      date: fact.date || day,
      lastUsed: later(fact.lastUsed, day),
    });
    graded++;
  }
  const added: string[] = [];
  for (const fresh of plan.add ?? []) {
    const name = fresh.name ?? freeName(imported?.split('/')[0] ?? day, known, named);
    if (!FACT_NAME.test(name) || known.has(name)) throw new PlanRefused(`cannot add fact ${name}`);
    const fact: Fact = {
      name,
      ...initial(fresh.keep ? EASY : GOOD),
      kind: fresh.kind,
      date: imported === undefined ? day : '',
      source: fresh.source,
      lastUsed: day,
      text: fresh.text,
    };
    writeFact(fact);
    known.set(name, fact);
    added.push(name);
  }
  if (plan.memory !== undefined) writes.push(['MEMORY.md', withNewline(plan.memory)]);
  writes.push(...Object.entries(files));
  memory.writeAll(writes);
  memory.commit(`memory: dreaming ${imported ?? day}`);
  return { graded, overwritten: overwritten.size, added };
}

function freeName(prefix: string, taken: Map<string, Fact>, reserved: Set<string>): string {
  for (let i = 1; ; i++) {
    const name = `${prefix}-${String(i).padStart(3, '0')}.md`;
    if (!taken.has(name) && !reserved.has(name)) return name;
  }
}

function checkKind(kind: unknown): void {
  if (!isKind(kind)) throw new PlanRefused(`not a kind: ${JSON.stringify(kind)}; a fact is ${KINDS.join(', ')}`);
}

function checkSources(values: readonly string[] | undefined): void {
  for (const value of values ?? []) {
    if (value.trim() === '' || /[,[\]\r\n]/.test(value))
      throw new PlanRefused(`not a source: ${JSON.stringify(value)}`);
  }
}

function later(a: string, b: string): string {
  return a > b ? a : b;
}

function withNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}
