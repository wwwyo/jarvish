// What Jarvis has in front of it from the first word of every conversation, beside its built-in instructions
// (instructions.ts):
//
// - SOUL.md: who Jarvis is and how it behaves, in the owner's words. The owner's copy lives in the data folder,
//   made from wrapper/SOUL.md on the first start (and brought up to a new starter while the owner has not edited
//   it), and goes into the system prompt.
// - The owner's list of what to always load: resources of the MCP servers the owner added (extensions.ts), each
//   named by the server and the resource's URI, switched on in the settings window on that server's page. No entry
//   is treated specially, and nothing is cut to a length here: a source that wants a limit keeps it itself. (Files
//   on the Mac were once entries too; a list that still holds one reads without it.)
//
// The list is kept in always.json in the data folder and changed through /always (app.ts), for the settings window.
// It is read afresh at the start of each conversation (Claude Code's SessionStart, which also follows a resume
// and a compaction; Pi's agent being built). A change to the list or to SOUL.md starts the harness again on the
// same talk before the next message. An entry that cannot be read is left out with a warning that names it, and
// the talk goes on with the rest.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';

import { ROOT } from './bundled.ts';
import type { McpServerEntry } from './extensions.ts';
import { type MakeTransport, transportFor } from './mcp-client.ts';
import type { Words } from './words/index.ts';

export interface AlwaysItem {
  server: string;
  uri: string;
}

/** At most this many entries. */
export const MAX_ALWAYS = 50;
/** The longest SOUL.md the settings window keeps. */
export const MAX_SOUL = 50_000;
/** How long one entry may take to read. Claude Code waits on the SessionStart hook, which gives up at 10 s. */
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
/** A file entry from before files were taken off the list: read past, never loaded. */
const OLD_FILE = z.strictObject({ file: z.string() });
export const ALWAYS_LIST = z
  .array(ITEM)
  .max(MAX_ALWAYS)
  .refine((items) => new Set(items.map(itemKey)).size === items.length, 'duplicate');

/** Every message in a failed check, those inside a union's branches too. */
function messages(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.flatMap((issue) => [
    issue.message,
    ...(issue.code === 'invalid_union' ? issue.errors.flatMap(messages) : []),
  ]);
}

function itemKey(item: AlwaysItem): string {
  return `mcp:${item.server}:${item.uri}`;
}

/** The entry as Jarvis is shown it: the resource and its server. */
export function itemLabel(item: AlwaysItem): string {
  return `${item.uri}（${item.server}）`;
}

/** Checks a list from the settings window; the list, or why it was refused, in the owner's words. */
export function checkAlwaysList(input: unknown, w: Words): AlwaysItem[] | string {
  const parsed = ALWAYS_LIST.safeParse(input);
  if (parsed.success) return parsed.data;
  const said = messages(parsed.error.issues);
  if (said.includes('duplicate')) return w.always.duplicate;
  if (said.includes('uri')) return w.always.badUri;
  if (said.includes('server name')) return w.always.badServer;
  return w.always.badList(MAX_ALWAYS);
}

/** Why an entry could not be read, said in the owner's words when it is shown (words/). */
export type UnreadWhy =
  | { kind: 'no-server'; server: string }
  | { kind: 'timeout'; seconds: number }
  | { kind: 'no-text' }
  | { kind: 'list-broken' }
  | { kind: 'list-unreadable' }
  /** What the server or the system said, as it said it. */
  | { kind: 'error'; message: string };

/** An entry that could not be read; the list itself (always.json) has no entry. */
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

/** The reason in the owner's words. */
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

/** One entry that could not be read, with why, in the owner's words; no entry is the list itself. */
export function unreadText({ item, why }: Unread, w: Words): string {
  return w.always.unreadEntry(item ? w.always.entry(item) : 'always.json', unreadWhy(why, w));
}

/** The warning the owner sees when entries could not be read; the talk goes on without them. */
export function alwaysWarning(failed: readonly Unread[], w: Words): string {
  return w.always.unread(failed.map((unread) => unreadText(unread, w)));
}

/** The list, kept as JSON in the data folder (owner-only). A broken file reads as no list, with why. */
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

/**
 * The starters Jarvis shipped before, by their SHA-256. A copy in the data folder that is still exactly one of them
 * was never edited by the owner, so it takes the new starter; any edit keeps the owner's copy as it is.
 */
const FORMER_SOULS = new Set([
  '68c94eba35e916dbcd2ee568d14f36fa95010d8762f32800f1f33a528bb938df',
  'f3a28dc221dfe90aee5c4ce95cd070193ec9a5d3dc7e75c964e066f22d4f565b',
  '6961d8649c12ae0273e3d813ef1600a109f474244b20c21f40c0ff8991bf0e60',
  '5aa7ea501fa2de412d30d07bba266a81b5da204414bfd323d9a319838781f443',
  'f27385e9120ab7a1a538e5b67a7767fd94f3085e4aaee2a5d7dbe21ee5f03fe2',
]);

/** The owner's SOUL.md in the data folder, made from the starter the first time and kept up with it until edited. */
export function ensureSoul(dataDir: string): string {
  const path = join(dataDir, 'SOUL.md');
  const starter = (): string => readFileSync(join(ROOT, 'wrapper', 'SOUL.md'), 'utf8');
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
  /** What goes in front of Jarvis, or '' when the list is empty or nothing could be read. */
  text: string;
  /** The entries that could not be read, with why. */
  failed: Unread[];
}

/** What a harness asks for at the start of a conversation. */
export interface AlwaysContext {
  /** SOUL.md's text with its heading for the system prompt, or '' when there is none. */
  soul(): string;
  /** Changes when the list or SOUL.md changes, so the harness starts again on the same talk. */
  fingerprint(): string;
  load(): Promise<AlwaysLoaded>;
}

export interface AlwaysOptions {
  dataDir: string;
  /** The MCP servers the owner added, read when the list is loaded. */
  servers(): readonly McpServerEntry[];
  /** Reads one resource's text (tests read without a network or a process). */
  readResource?: (entry: McpServerEntry, uri: string) => Promise<string>;
  /** Makes the transport for the default reader. */
  transport?: MakeTransport;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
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

  /** SOUL.md as it is: empty when there is none yet (the owner can write one), null when it could not be read. */
  soulText(): string | null {
    if (!existsSync(this.soulPath)) return '';
    return readText(this.soulPath);
  }

  /** Keeps SOUL.md as the owner rewrote it in the settings window; false when it could not be written. */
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

  async load(): Promise<AlwaysLoaded> {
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
    results.forEach((result, index) => {
      const item = items[index];
      if (!item) return;
      if (result.status === 'fulfilled') {
        parts.push(`<always source="${itemLabel(item)}">\n${result.value.trimEnd()}\n</always>`);
      } else {
        failed.push({ item, why: whyOf(result.reason) });
      }
    });
    const text =
      parts.length > 0
        ? `What the user chose to always load, read at the start of every conversation:\n\n${parts.join('\n\n')}`
        : '';
    return { text, failed };
  }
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

/** Connects to the server for this one read, and lets go. Text contents only. */
async function readResource(
  entry: McpServerEntry,
  uri: string,
  options: AlwaysOptions,
  timeout: number,
): Promise<string> {
  const client = new Client({ name: 'jarvis-always', version: '0.1.0' });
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
