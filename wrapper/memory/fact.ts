import { retrievability, type Strength } from './fsrs.ts';

export const KINDS = ['semantic', 'episodic', 'procedural'] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (value: unknown): value is Kind => (KINDS as readonly unknown[]).includes(value);

export interface Fact extends Strength {
  name: string;
  kind: Kind;
  date: string;
  source: string[];
  lastUsed: string;
  text: string;
}

export const FACT_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]*\.md$/u;
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseFact(name: string, raw: string): Fact {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const head = new Map<string, string>();
  for (const line of (match?.[1] ?? '').split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) head.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const date = head.get('date') ?? '';
  const s = Number(head.get('S'));
  const d = Number(head.get('D'));
  const kind = head.get('kind');
  return {
    name,
    kind: isKind(kind) ? kind : 'semantic',
    date,
    source: list(head.get('source')),
    s: Number.isFinite(s) && s > 0 ? s : 3.7145,
    d: Number.isFinite(d) ? d : 5,
    lastUsed: head.get('last_used') || date,
    text: (match ? match[2] : raw)?.replace(/\s+$/, '') ?? '',
  };
}

export function formatFact(fact: Fact): string {
  return [
    '---',
    `kind: ${fact.kind}`,
    ...(fact.date ? [`date: ${fact.date}`] : []),
    `source: [${fact.source.join(', ')}]`,
    `S: ${round(fact.s)}`,
    `D: ${round(fact.d)}`,
    `last_used: ${fact.lastUsed}`,
    '---',
    fact.text,
    '',
  ].join('\n');
}

export function fromImportOnly(fact: Pick<Fact, 'source'>): boolean {
  return fact.source.length > 0 && fact.source.every((source) => source.startsWith('import:'));
}

export function factR(fact: Fact, today: string): number {
  return retrievability(daysBetween(fact.lastUsed, today), fact.s);
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / DAY_MS));
}

export function dayOf(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function list(value: string | undefined): string[] {
  if (!value) return [];
  const inner = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  return inner
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function round(n: number): string {
  return String(Math.round(n * 10_000) / 10_000);
}
