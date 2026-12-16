export const KINDS = ['semantic', 'episodic', 'procedural'] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (value: unknown): value is Kind => (KINDS as readonly unknown[]).includes(value);

export interface Fact {
  name: string;
  kind: Kind;
  date: string;
  source: string[];
  text: string;
}

export const FACT_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]*\.md$/u;

export function parseFact(name: string, raw: string): Fact {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const head = new Map<string, string>();
  for (const line of (match?.[1] ?? '').split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) head.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const kind = head.get('kind');
  return {
    name,
    kind: isKind(kind) ? kind : 'semantic',
    date: head.get('date') ?? '',
    source: list(head.get('source')),
    text: (match ? match[2] : raw)?.replace(/\s+$/, '') ?? '',
  };
}

export function formatFact(fact: Fact): string {
  return [
    '---',
    `kind: ${fact.kind}`,
    ...(fact.date ? [`date: ${fact.date}`] : []),
    `source: [${fact.source.join(', ')}]`,
    '---',
    fact.text,
    '',
  ].join('\n');
}

export function fromImportOnly(fact: Pick<Fact, 'source'>): boolean {
  return fact.source.length > 0 && fact.source.every((source) => source.startsWith('import:'));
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
