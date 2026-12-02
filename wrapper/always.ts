// What Jarvis has in front of it from the first word of every conversation, beside its built-in instructions
// (instructions.ts):
//
// - SOUL.md: who Jarvis is and how it behaves, in the owner's words. The owner's copy lives in the data folder,
//   made from wrapper/SOUL.md on the first start, and goes into the system prompt.
// - The owner's list of what to always load. Each entry is a file on the Mac, or a resource of an MCP server the
//   owner added (extensions.ts), named by the server and the resource's URI. No entry is treated specially, and
//   nothing is cut to a length here: a source that wants a limit keeps it itself.
//
// The list is kept in always.json in the data folder and changed through /always (app.ts), for the settings window.
// It is read afresh at the start of each conversation (Claude Code's SessionStart, which also follows a resume
// and a compaction; Pi's agent being built). A change to the list or to SOUL.md starts the harness again on the
// same talk before the next message. An entry that cannot be read is left out with a warning that names it, and
// the talk goes on with the rest.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import type { McpServerEntry } from './extensions.ts';
import { transportFor } from './mcp-client.ts';

export type AlwaysItem = { file: string } | { server: string; uri: string };

/** At most this many entries. */
export const MAX_ALWAYS = 50;
/** How long one entry may take to read. Claude Code waits on the SessionStart hook, which gives up at 10 s. */
const READ_TIMEOUT_MS = 7_000;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n\t]*$/, 'one line');
const ITEM = z.union([
  z.strictObject({ file: oneLine(1000) }),
  z.strictObject({
    server: oneLine(40).regex(/^[A-Za-z0-9_-]+$/, 'server name'),
    uri: oneLine(2000).refine((value) => URL.canParse(value), 'uri'),
  }),
]);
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
  return 'file' in item ? `file:${item.file}` : `mcp:${item.server}:${item.uri}`;
}

/** The entry in words, for the owner and for Jarvis: the file, or the resource and its server. */
export function itemLabel(item: AlwaysItem): string {
  return 'file' in item ? item.file : `${item.uri}（${item.server}）`;
}

/** Checks a list from the settings window; the list, or why it was refused, in words for the owner. */
export function checkAlwaysList(input: unknown): AlwaysItem[] | string {
  const parsed = ALWAYS_LIST.safeParse(input);
  if (parsed.success) return parsed.data;
  const said = messages(parsed.error.issues);
  if (said.includes('duplicate')) return '同じものが二度入っています。';
  if (said.includes('uri')) return 'resource の URI が正しくありません（例: seahorse:///USER.md）。';
  if (said.includes('server name')) return 'サーバーの名前は、足した MCP サーバーの名前で書いてください。';
  return `ファイルか、MCP サーバーの名前と resource の URI で、${MAX_ALWAYS} 個まで並べてください。`;
}

/** The list, kept as JSON in the data folder (owner-only). A broken file reads as no list, with why. */
export class AlwaysFile {
  readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, 'always.json');
  }

  read(): { items: AlwaysItem[]; broken?: string } {
    if (!existsSync(this.path)) return { items: [] };
    try {
      const parsed = z.object({ items: ALWAYS_LIST }).safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
      if (parsed.success) return { items: parsed.data.items };
      return { items: [], broken: 'always.json の形が正しくありません' };
    } catch {
      return { items: [], broken: 'always.json が読めません' };
    }
  }

  write(items: readonly AlwaysItem[]): void {
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ items }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.path);
  }
}

/** The owner's SOUL.md in the data folder, made from the starter the first time. */
export function ensureSoul(dataDir: string): string {
  const path = join(dataDir, 'SOUL.md');
  if (!existsSync(path)) {
    try {
      writeFileSync(path, readFileSync(new URL('./SOUL.md', import.meta.url), 'utf8'), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  return path;
}

export interface AlwaysLoaded {
  /** What goes in front of Jarvis, or '' when the list is empty or nothing could be read. */
  text: string;
  /** The entries that could not be read, in words, with why. */
  failed: string[];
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
  transport?: (entry: McpServerEntry, env: NodeJS.ProcessEnv) => Transport;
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

  soul(): string {
    const text = readText(this.soulPath)?.trim() ?? '';
    return text ? `Your SOUL.md, who you are and how you act:\n${text}` : '';
  }

  fingerprint(): string {
    return JSON.stringify([this.list.read().items, readText(this.soulPath) ?? '']);
  }

  async load(): Promise<AlwaysLoaded> {
    const { items, broken } = this.list.read();
    const failed: string[] = broken ? [broken] : [];
    const timeout = this.#options.timeoutMs ?? READ_TIMEOUT_MS;
    const read = this.#options.readResource ?? ((entry, uri) => readResource(entry, uri, this.#options, timeout));
    const servers = this.#options.servers();
    const results = await Promise.allSettled(
      items.map(async (item) => {
        if ('file' in item) return readFile(item.file, this.#options.dataDir);
        const entry = servers.find((server) => server.name === item.server);
        if (!entry) throw new Error(`MCP サーバー ${item.server} は足されていません`);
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
        const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
        failed.push(`${itemLabel(item)}（${shorten(reason, 160)}）`);
      }
    });
    const text =
      parts.length > 0
        ? `What the user chose to always load, read at the start of every conversation:\n\n${parts.join('\n\n')}`
        : '';
    return { text, failed };
  }
}

/** The warning the owner sees when entries could not be read; the talk goes on without them. */
export function alwaysWarning(failed: readonly string[]): string {
  return `常に読み込むもののうち、${failed.join('、')} を読めませんでした。ほかのものだけで続けます。`;
}

/** A file on the list: absolute, from the home folder (~/), or in the data folder. */
function readFile(file: string, dataDir: string): string {
  const path = file.startsWith('~/') ? join(homedir(), file.slice(2)) : isAbsolute(file) ? file : join(dataDir, file);
  const text = readText(path);
  if (text === null) throw new Error(`${basename(path)} が見つからないか、読めません`);
  return text;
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
    await client.connect((options.transport ?? transportFor)(entry, options.env ?? process.env), { timeout });
    const result = await client.readResource({ uri }, { timeout });
    const texts = result.contents.flatMap((content) => ('text' in content ? [content.text] : []));
    if (texts.length === 0) throw new Error('文字の中身がありません');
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
      timer = setTimeout(() => reject(new Error(`${ms / 1000} 秒で読めませんでした`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function shorten(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
