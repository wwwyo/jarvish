import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';

import { ROOT } from './bundled.ts';
import type { McpServerEntry } from './extensions.ts';
import { type MakeTransport, transportFor } from './mcp-client.ts';
import type { SaidLine } from './memory/memory.ts';
import type { Words } from './words/index.ts';

export interface AlwaysItem {
  server: string;
  uri: string;
}

export const MAX_ALWAYS = 50;
export const MAX_SOUL = 50_000;
const READ_TIMEOUT_MS = 7_000;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n\t]*$/, 'one line');
const ITEM = z.strictObject({
  server: oneLine(40).regex(/^[A-Za-z0-9_-]+$/, 'server name'),
  uri: oneLine(2000).refine((value) => URL.canParse(value), 'uri'),
});
const OLD_FILE = z.strictObject({ file: z.string() });
export const ALWAYS_LIST = z
  .array(ITEM)
  .max(MAX_ALWAYS)
  .refine((items) => new Set(items.map(itemKey)).size === items.length, 'duplicate');

function messages(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.flatMap((issue) => [
    issue.message,
    ...(issue.code === 'invalid_union' ? issue.errors.flatMap(messages) : []),
  ]);
}

function itemKey(item: AlwaysItem): string {
  return `mcp:${item.server}:${item.uri}`;
}

export function itemLabel(item: AlwaysItem): string {
  return `${item.uri}（${item.server}）`;
}

export function checkAlwaysList(input: unknown, w: Words): AlwaysItem[] | string {
  const parsed = ALWAYS_LIST.safeParse(input);
  if (parsed.success) return parsed.data;
  const said = messages(parsed.error.issues);
  if (said.includes('duplicate')) return w.always.duplicate;
  if (said.includes('uri')) return w.always.badUri;
  if (said.includes('server name')) return w.always.badServer;
  return w.always.badList(MAX_ALWAYS);
}

export type UnreadWhy =
  | { kind: 'no-server'; server: string }
  | { kind: 'timeout'; seconds: number }
  | { kind: 'no-text' }
  | { kind: 'list-broken' }
  | { kind: 'list-unreadable' }
  | { kind: 'error'; message: string };

export interface Unread {
  item?: AlwaysItem;
  why: UnreadWhy;
}

class UnreadError extends Error {
  readonly why: UnreadWhy;
  constructor(why: UnreadWhy) {
    super(why.kind);
    this.why = why;
  }
}

function unreadWhy(why: UnreadWhy, w: Words): string {
  switch (why.kind) {
    case 'no-server':
      return w.always.noServer(why.server);
    case 'timeout':
      return w.always.timeout(why.seconds);
    case 'no-text':
      return w.always.noText;
    case 'list-broken':
      return w.always.listBroken;
    case 'list-unreadable':
      return w.always.listUnreadable;
    case 'error':
      return shorten(why.message, 160);
  }
}

export function unreadText({ item, why }: Unread, w: Words): string {
  return w.always.unreadEntry(item ? w.always.entry(item) : 'always.json', unreadWhy(why, w));
}

export function alwaysWarning(failed: readonly Unread[], w: Words): string {
  return w.always.unread(failed.map((unread) => unreadText(unread, w)));
}

export class AlwaysFile {
  readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, 'always.json');
  }

  read(): { items: AlwaysItem[]; broken?: UnreadWhy } {
    if (!existsSync(this.path)) return { items: [] };
    try {
      const raw = z.object({ items: z.array(z.unknown()) }).safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
      const items = raw.success ? raw.data.items.filter((item) => !OLD_FILE.safeParse(item).success) : null;
      const parsed = z.object({ items: ALWAYS_LIST }).safeParse({ items });
      if (parsed.success) return { items: parsed.data.items };
      return { items: [], broken: { kind: 'list-broken' } };
    } catch {
      return { items: [], broken: { kind: 'list-unreadable' } };
    }
  }

  write(items: readonly AlwaysItem[]): void {
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ items }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.path);
  }
}

const FORMER_SOULS = new Set([
  '68c94eba35e916dbcd2ee568d14f36fa95010d8762f32800f1f33a528bb938df',
  'f3a28dc221dfe90aee5c4ce95cd070193ec9a5d3dc7e75c964e066f22d4f565b',
  '6961d8649c12ae0273e3d813ef1600a109f474244b20c21f40c0ff8991bf0e60',
  '5aa7ea501fa2de412d30d07bba266a81b5da204414bfd323d9a319838781f443',
  'f27385e9120ab7a1a538e5b67a7767fd94f3085e4aaee2a5d7dbe21ee5f03fe2',
  'c1ecb1084bf3233140002831d3ff537b45f82db6571cda92ac37ca2289da7e26',
  '9469369f40876f0935d1034fcf999eea0fa8483232c2309b6895dfbaae53ff35',
  'e774876e1f4018d04d1957c6c6f48d9abcaf33c9670f69af1dfde059c358be38',
]);

export function ensureSoul(dataDir: string): string {
  const path = join(dataDir, 'SOUL.md');
  const starter = (): string => readFileSync(join(ROOT, 'apps', 'server', 'SOUL.md'), 'utf8');
  if (!existsSync(path)) {
    try {
      writeFileSync(path, starter(), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    return path;
  }
  let kept: string;
  try {
    kept = readFileSync(path, 'utf8');
  } catch {
    return path;
  }
  if (FORMER_SOULS.has(createHash('sha256').update(kept).digest('hex'))) {
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, starter(), { mode: 0o600 });
    renameSync(temp, path);
  }
  return path;
}

export interface AlwaysLoaded {
  text: string;
  failed: Unread[];
}

export interface AlwaysContext {
  soul(): string;
  fingerprint(): string;
  load(conversationId: string): Promise<AlwaysLoaded>;
}

export interface AlwaysOptions {
  dataDir: string;
  servers(): readonly McpServerEntry[];
  readResource?: (entry: McpServerEntry, uri: string) => Promise<string>;
  transport?: MakeTransport;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  memory?: () => string;
  recent?: (conversationId: string) => SaidLine[][];
}

export class Always implements AlwaysContext {
  readonly list: AlwaysFile;
  readonly soulPath: string;
  readonly #options: AlwaysOptions;

  constructor(options: AlwaysOptions) {
    this.#options = options;
    this.list = new AlwaysFile(options.dataDir);
    this.soulPath = ensureSoul(options.dataDir);
  }

  soulText(): string | null {
    if (!existsSync(this.soulPath)) return '';
    return readText(this.soulPath);
  }

  writeSoul(text: string): boolean {
    const temp = `${this.soulPath}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, text, { mode: 0o600 });
      renameSync(temp, this.soulPath);
      return true;
    } catch {
      return false;
    }
  }

  soul(): string {
    const text = readText(this.soulPath)?.trim() ?? '';
    return text ? `Your SOUL.md, who you are and how you act:\n${text}` : '';
  }

  fingerprint(): string {
    return JSON.stringify([this.list.read().items, readText(this.soulPath) ?? '']);
  }

  async load(conversationId: string): Promise<AlwaysLoaded> {
    const { items, broken } = this.list.read();
    const failed: Unread[] = broken ? [{ why: broken }] : [];
    const timeout = this.#options.timeoutMs ?? READ_TIMEOUT_MS;
    const read = this.#options.readResource ?? ((entry, uri) => readResource(entry, uri, this.#options, timeout));
    const servers = this.#options.servers();
    const results = await Promise.allSettled(
      items.map(async (item) => {
        const entry = servers.find((server) => server.name === item.server);
        if (!entry) throw new UnreadError({ kind: 'no-server', server: item.server });
        return within(read(entry, item.uri), timeout);
      }),
    );
    const parts: string[] = [];
    let memory = '';
    try {
      memory = this.#options.memory?.().trim() ?? '';
    } catch (error) {
      failed.push({ why: { kind: 'error', message: (error as Error).message } });
    }
    let recent: SaidLine[][] = [];
    try {
      recent = this.#options.recent?.(conversationId) ?? [];
    } catch (error) {
      failed.push({ why: { kind: 'error', message: (error as Error).message } });
    }
    results.forEach((result, index) => {
      const item = items[index];
      if (!item) return;
      if (result.status === 'fulfilled') {
        parts.push(`<always source="${itemLabel(item)}">\n${result.value.trimEnd()}\n</always>`);
      } else {
        failed.push({ item, why: whyOf(result.reason) });
      }
    });
    const text = [
      memory ? `The user's long-term memory, MEMORY.md, read at the start of every conversation:\n\n${memory}` : '',
      recent.length > 0
        ? `Your last ${recent.length} conversations with the user before this one, from the raw log, oldest first:\n\n${recent.map(conversationText).join('\n\n')}`
        : '',
      parts.length > 0
        ? `What the user chose to always load, read at the start of every conversation:\n\n${parts.join('\n\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    return { text, failed };
  }
}

function conversationText(lines: SaidLine[]): string {
  const said = lines.map((line) => `${line.speaker === 'user' ? 'user' : 'you'}: ${line.text}`).join('\n');
  return `<conversation started="${lines[0]?.at ?? ''}">\n${said}\n</conversation>`;
}

function whyOf(reason: unknown): UnreadWhy {
  if (reason instanceof UnreadError) return reason.why;
  return { kind: 'error', message: reason instanceof Error ? reason.message : String(reason) };
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

async function readResource(
  entry: McpServerEntry,
  uri: string,
  options: AlwaysOptions,
  timeout: number,
): Promise<string> {
  const client = new Client({ name: 'navie-always', version: '0.1.0' });
  try {
    await client.connect(await (options.transport ?? transportFor)(entry, options.env ?? process.env), { timeout });
    const result = await client.readResource({ uri }, { timeout });
    const texts = result.contents.flatMap((content) => ('text' in content ? [content.text] : []));
    if (texts.length === 0) throw new UnreadError({ kind: 'no-text' });
    return texts.join('\n');
  } finally {
    await client.close().catch(() => undefined);
  }
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new UnreadError({ kind: 'timeout', seconds: ms / 1000 })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function shorten(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
