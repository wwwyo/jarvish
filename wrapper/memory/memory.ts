import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { dayOf, type Fact, FACT_NAME, factR, formatFact, parseFact } from './fact.ts';
import { globsAllow, parseRgArgs, rg, type RgResult } from './rg.ts';

export const NOTES = ['MEMORY.md'] as const;
export const EDITABLE = NOTES;
export type Editable = (typeof EDITABLE)[number];
export const MEMORY_MAX_CHARS = 8_000;
export const noteLength = (text: string): number => [...text.replace(/\r?\n$/, '')].length;
const READ_LIMIT = 2_000;
export const LOG_FILE = /^log\/\d{4}-\d{2}-\d{2}\.jsonl$/;
export const IMPORT_SOURCE = 'import:';
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 30_000;

const STARTERS: Record<(typeof NOTES)[number], string> = {
  'MEMORY.md':
    '# MEMORY\n\nWhat an AI should always know about the user, the most important points, and what is in this memory.\n',
};

export class MemoryError extends Error {}

export class PlanRefused extends MemoryError {}

export type LogEntry =
  | { kind: 'message'; speaker: string; text: string; client?: string; conversation?: string }
  | { kind: 'tool'; tool: string; args: unknown; files?: string[] }
  | { kind: 'cleared'; conversation: string };

export interface SaidLine {
  at: string;
  speaker: 'user' | 'assistant';
  text: string;
}

const RECENT_LINES = 20;
const RECENT_LINE_CHARS = 600;

export interface MemoryOptions {
  now?: () => Date;
  git?: boolean;
}

export class Memory {
  #dir: string;
  readonly now: () => Date;
  private git: boolean;
  readonly #withGit: boolean;

  constructor(dir: string, options: MemoryOptions = {}) {
    this.#dir = dir;
    this.now = options.now ?? (() => new Date());
    this.#withGit = options.git ?? true;
    mkdirSync(join(dir, 'facts'), { recursive: true, mode: 0o700 });
    mkdirSync(join(dir, 'log'), { recursive: true, mode: 0o700 });
    for (const name of NOTES) {
      const path = join(dir, name);
      try {
        writeFileSync(path, STARTERS[name], { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    this.git = this.#withGit && hasGit();
    if (this.git && !existsSync(join(dir, '.git'))) {
      this.locked(() => {
        if (existsSync(join(dir, '.git'))) return;
        try {
          runGit(dir, ['init', '-q']);
        } catch (error) {
          console.error(`[jarvis] memory: could not start the memory's Git history: ${(error as Error).message}`);
          this.git = false;
          return;
        }
        this.commit('memory: start the memory');
      });
    }
  }

  get dir(): string {
    return this.#dir;
  }

  moveTo(dir: string): void {
    if (dir === this.#dir) return;
    const moved = new Memory(dir, { now: this.now, git: this.#withGit });
    this.#dir = moved.dir;
    this.git = moved.git;
  }

  today(): string {
    return dayOf(this.now());
  }

  facts(): Fact[] {
    const today = this.today();
    return readdirSync(join(this.dir, 'facts'))
      .filter((name) => FACT_NAME.test(name))
      .map((name) => parseFact(name, readFileSync(join(this.dir, 'facts', name), 'utf8')))
      .map((fact) => ({ fact, r: factR(fact, today) }))
      .sort((a, b) => b.r - a.r || a.fact.name.localeCompare(b.fact.name))
      .map(({ fact }) => fact);
  }

  logDays(): string[] {
    return readdirSync(join(this.dir, 'log'))
      .filter((name) => LOG_FILE.test(`log/${name}`))
      .map((name) => name.slice(0, -'.jsonl'.length))
      .sort()
      .reverse();
  }

  logLines(day: string): string[] {
    const path = join(this.dir, 'log', `${day}.jsonl`);
    if (!LOG_FILE.test(`log/${day}.jsonl`) || !existsSync(path)) return [];
    const lines = readFileSync(path, 'utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  }

  recentConversations(conversation: string, count: number): SaidLine[][] {
    const found: SaidLine[][] = [];
    let kept: SaidLine[] | null = null;
    for (const day of this.logDays()) {
      for (const line of this.logLines(day).reverse()) {
        const entry = parseEntry(line);
        if (entry?.conversation !== conversation) continue;
        if (entry.kind === 'cleared') {
          if (kept?.length) found.push(kept.reverse());
          if (found.length === count) return found.reverse();
          kept = [];
        } else if (kept && kept.length < RECENT_LINES) {
          kept.push({ at: entry.at, speaker: entry.speaker, text: entry.text.slice(0, RECENT_LINE_CHARS) });
        }
      }
    }
    if (kept?.length) found.push(kept.reverse());
    return found.reverse();
  }

  rg(args: readonly string[]): RgResult {
    const options = parseRgArgs(args);
    const wanted = options.paths.map((p) => p.replace(/^\.\//, '').replace(/\/+$/, ''));
    for (const path of wanted) {
      const fact = /^facts\/[^/]+$/.test(path);
      if (!(path === 'facts' || path === 'log' || path === '.' || fact || LOG_FILE.test(path))) {
        throw new MemoryError(`rg searches facts/ and log/ only: ${path}`);
      }
    }
    const every = wanted.length === 0 || wanted.includes('.');
    const allFacts = every || wanted.includes('facts');
    const allLog = every || wanted.includes('log');
    const chosen = (all: boolean, path: string) =>
      (all || wanted.includes(path)) && globsAllow(options.globs, path.slice(path.lastIndexOf('/') + 1));
    const facts = this.facts()
      .map((fact) => `facts/${fact.name}`)
      .filter((path) => chosen(allFacts, path))
      .map((path) => ({ path, text: readFileSync(join(this.dir, path), 'utf8') }));
    const log = this.logDays()
      .map((day) => `log/${day}.jsonl`)
      .filter((path) => chosen(allLog, path))
      .map((path) => {
        const text = readFileSync(join(this.dir, path), 'utf8');
        return { path, text, searched: (line: string) => isMessage(line) };
      });
    return rg([...facts, ...log], options);
  }

  read(path: string, offset = 1, limit = READ_LIMIT): string {
    const clean = path.replace(/^\.\//, '');
    const allowed =
      (NOTES as readonly string[]).includes(clean) ||
      (/^facts\/[^/]+$/.test(clean) && FACT_NAME.test(clean.slice(6))) ||
      LOG_FILE.test(clean);
    const full = join(this.dir, clean);
    if (!allowed || !existsSync(full) || !statSync(full).isFile()) {
      throw new MemoryError(`no such file in memory: ${path}`);
    }
    const lines = readFileSync(full, 'utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    const start = Math.max(1, offset < 0 ? lines.length + offset + 1 : offset);
    return lines
      .slice(start - 1, start - 1 + limit)
      .map((line, i) => `${start + i}\t${line}`)
      .join('\n');
  }

  note(name: Editable): string {
    return readFileSync(join(this.dir, name), 'utf8');
  }

  edit(file: string, oldString: string, newString: string, replaceAll = false): void {
    if (!(EDITABLE as readonly string[]).includes(file)) {
      throw new MemoryError(`only ${EDITABLE.join(', ')} can be edited; facts are written by dreaming`);
    }
    this.locked(() => this.editUnlocked(file, oldString, newString, replaceAll));
  }

  private editUnlocked(file: string, oldString: string, newString: string, replaceAll: boolean): void {
    const path = join(this.dir, file);
    const before = readFileSync(path, 'utf8');
    let after: string;
    if (oldString === '') {
      after = `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}${newString}`;
      if (!after.endsWith('\n')) after += '\n';
    } else {
      const found = before.split(oldString).length - 1;
      if (found === 0) throw new MemoryError(`old_string not found in ${file}`);
      if (found > 1 && !replaceAll) {
        throw new MemoryError(`old_string appears ${found} times in ${file}; add context or set replace_all`);
      }
      after = replaceAll ? before.split(oldString).join(newString) : before.replace(oldString, () => newString);
    }
    const length = noteLength(after);
    if (length > MEMORY_MAX_CHARS && length > noteLength(before)) {
      throw new MemoryError(
        `${file} would be ${length} characters; it holds at most ${MEMORY_MAX_CHARS}. Shorten it in the same edit, or leave the detail to dreaming.`,
      );
    }
    this.write(file, after);
    this.commit(`memory: edit ${file}`, [file]);
  }

  log(entry: LogEntry): string {
    return this.locked(() => {
      const at = this.now();
      const file = `log/${dayOf(at)}.jsonl`;
      const path = join(this.dir, file);
      appendFileSync(path, `${JSON.stringify({ at: at.toISOString(), ...entry })}\n`, { mode: 0o600 });
      const lines = readFileSync(path, 'utf8').split('\n').length - 1;
      return `${file}#L${lines}`;
    });
  }

  locked<T>(run: () => T): T {
    const lock = join(this.dir, '.lock');
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() - statMtime(lock) > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
        else if (Date.now() > deadline) throw new MemoryError('the memory is busy; try again');
        else Atomics.wait(SLEEP, 0, 0, 10);
      }
    }
    try {
      return run();
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }

  write(relative: string, content: string): void {
    const path = join(this.dir, relative);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, content, { mode: 0o600 });
    try {
      renameSync(temp, path);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  writeAll(files: readonly (readonly [relative: string, content: string])[]): void {
    const before = files.map(([relative]) => {
      const path = join(this.dir, relative);
      return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    });
    let done = 0;
    try {
      for (const [relative, content] of files) {
        this.write(relative, content);
        done++;
      }
    } catch (error) {
      for (let i = done - 1; i >= 0; i--) {
        const relative = files[i]?.[0] ?? '';
        const old = before[i];
        if (old === undefined) rmSync(join(this.dir, relative), { force: true });
        else this.write(relative, old);
      }
      throw error;
    }
  }

  writeFact(fact: Fact): void {
    if (!FACT_NAME.test(fact.name)) throw new MemoryError(`not a fact file name: ${fact.name}`);
    this.write(`facts/${fact.name}`, formatFact(fact));
  }

  commit(message: string, paths?: string[]): boolean {
    if (!this.git) return true;
    try {
      runGit(this.dir, ['add', '-A', '--', ...(paths ?? ['.', ':(exclude).night*'])]);
      const staged = runGit(this.dir, ['diff', '--cached', '--name-only']);
      if (staged.trim() === '' && paths) return true;
      runGit(this.dir, ['commit', '-q', '--allow-empty', '-m', message]);
      return true;
    } catch (error) {
      console.error(`[jarvis] memory: could not record "${message}" in Git: ${(error as Error).message}`);
      return false;
    }
  }
}

const SLEEP = new Int32Array(new SharedArrayBuffer(4));

type ConversationEntry =
  ({ kind: 'message'; conversation: string } & SaidLine) | { kind: 'cleared'; conversation: string; at: string };

function parseEntry(line: string): ConversationEntry | null {
  try {
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (typeof entry.at !== 'string' || typeof entry.conversation !== 'string') return null;
    if (entry.kind === 'cleared') return { kind: 'cleared', conversation: entry.conversation, at: entry.at };
    if (entry.kind !== 'message' || typeof entry.text !== 'string') return null;
    if (entry.speaker !== 'user' && entry.speaker !== 'assistant') return null;
    return {
      kind: 'message',
      conversation: entry.conversation,
      at: entry.at,
      speaker: entry.speaker,
      text: entry.text,
    };
  } catch {
    return null;
  }
}

function isMessage(line: string): boolean {
  try {
    return (JSON.parse(line) as { kind?: unknown }).kind === 'message';
  } catch {
    return false;
  }
}

function statMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return Date.now();
  }
}

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    console.error('[jarvis] memory: git is not installed, so the memory keeps no history.');
    return false;
  }
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=jarvis', '-c', 'user.email=jarvis@localhost', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}
