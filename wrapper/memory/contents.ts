import { type Fact, factR, type Kind } from './fact.ts';
import { IMPORT_SOURCE, type Memory, MEMORY_MAX_CHARS, noteLength } from './memory.ts';

export interface NoteView {
  text: string;
  length: number;
  max: number;
}

export type Speaker = 'user' | 'assistant';

export interface SessionLine {
  at: string;
  speaker: Speaker;
  text: string;
}

export type Said = SessionLine | { document: string };

export interface FactView {
  name: string;
  kind: Kind;
  text: string;
  strength: number;
  lastUsed: string;
  said: Said[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOG_LINE = /^log\/(\d{4}-\d{2}-\d{2})\.jsonl#L(\d+)$/;

export const isDay = (day: string): boolean => DAY.test(day);

export function noteView(memory: Memory): NoteView {
  const text = memory.note('MEMORY.md');
  return { text, length: noteLength(text), max: MEMORY_MAX_CHARS };
}

export function factViews(memory: Memory): FactView[] {
  const today = memory.today();
  const days = new Map<string, string[]>();
  const lineOf = (day: string, n: number): string | undefined => {
    let lines = days.get(day);
    if (!lines) {
      lines = memory.logLines(day);
      days.set(day, lines);
    }
    return lines[n - 1];
  };
  return memory.facts().map((fact) => ({
    name: fact.name,
    kind: fact.kind,
    text: fact.text,
    strength: factR(fact, today),
    lastUsed: fact.lastUsed,
    said: saidOf(fact, lineOf),
  }));
}

export function sessionDays(memory: Memory): string[] {
  return memory.logDays();
}

export function sessionLines(memory: Memory, day: string): SessionLine[] {
  return memory.logLines(day).flatMap((line) => {
    const said = sessionLine(line);
    return said ? [said] : [];
  });
}

function saidOf(fact: Fact, lineOf: (day: string, n: number) => string | undefined): Said[] {
  return fact.source.flatMap((source): Said[] => {
    if (source.startsWith(IMPORT_SOURCE)) return [{ document: source.slice(IMPORT_SOURCE.length) }];
    const found = LOG_LINE.exec(source);
    const line = found ? lineOf(found[1] as string, Number(found[2])) : undefined;
    const said = line === undefined ? undefined : sessionLine(line);
    return said ? [said] : [];
  });
}

function sessionLine(line: string): SessionLine | undefined {
  try {
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (entry.kind !== 'message' || typeof entry.at !== 'string' || typeof entry.text !== 'string') return undefined;
    if (entry.speaker !== 'user' && entry.speaker !== 'assistant') return undefined;
    return { at: entry.at, speaker: entry.speaker, text: entry.text };
  } catch {
    return undefined;
  }
}
