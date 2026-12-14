import type { SendKey } from '../src/commands.ts';
import { FIELD_BEFORE_TURN_CHARACTERS, type FieldReplaced, type FieldText } from '../src/field.ts';
import type { Candidate, CheckAnswer, CommandRun, MarkedTurn } from '../wrapper/dictation-check.ts';
import {
  type Destination,
  dictate,
  type Dictated,
  type DictationParts,
  type FieldDestination,
  turnGoes,
} from './dictation.ts';

export const MARKED_HOLD_MS = 60_000;
const ENDED_KEPT = 20;
const READ_TRIES = 5;
const READ_EVERY_MS = 100;
const TURN_WINDOW_TIMES = 4;
const TURN_WINDOW_EXTRA = 16;

const QUOTES: Record<string, string> = { '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"' };

function asTyped(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚“”„]/g, (quote) => QUOTES[quote] ?? quote)
    .replace(/\s+/g, '');
}

function holdsTurn(text: string, turn: string): boolean {
  return asTyped(text).includes(asTyped(turn));
}

export function beforeTurn(text: string, turn: string): string | null {
  const wanted = asTyped(turn);
  if (wanted === '') return null;
  const end = text.trimEnd().length;
  const from = Math.max(0, end - (Math.max(turn.length, wanted.length) * TURN_WINDOW_TIMES + TURN_WINDOW_EXTRA));
  for (let at = end - 1; at >= from; at -= 1) {
    if (asTyped(text.slice(at, end)) === wanted) return text.slice(0, at);
  }
  return null;
}

export type Marked = Omit<MarkedTurn, 'key'>;

export interface LineParts extends DictationParts {
  read(): Promise<FieldText | null>;
  replace(pid: number, expected: string, text: string): Promise<FieldReplaced>;
  pressKey(pid: number, key: SendKey): Promise<boolean>;
  run(commandId: string): Promise<boolean>;
  check(app: string, turn: string, before: string): Promise<CheckAnswer>;
  tell(marked: Marked): Promise<string | null>;
  ended(turnId: string): Promise<void>;
  wait?(ms: number): Promise<void>;
}

export class DictationLine {
  readonly #parts: LineParts;
  readonly #fields = new Map<number, Promise<unknown>>();

  constructor(parts: LineParts) {
    this.#parts = parts;
  }

  dictate(text: string, into: FieldDestination): Promise<Dictated> {
    return this.#queue(into, async () => {
      let typed: string | null = null;
      const done = await dictate(text, into, {
        type: async (pid, words) => {
          const ok = await this.#parts.type(pid, words);
          if (ok) typed = words;
          return ok;
        },
      });
      if (done === 'typed' && typed !== null && !into.terminal) void this.#check(typed, into).catch(() => undefined);
      return done;
    });
  }

  #queue<T>(into: FieldDestination, step: () => Promise<T>): Promise<T> {
    const key = into.pid;
    const run = (this.#fields.get(key) ?? Promise.resolve()).then(step);
    const settled = run.catch(() => undefined);
    this.#fields.set(key, settled);
    void settled.then(() => {
      if (this.#fields.get(key) === settled) this.#fields.delete(key);
    });
    return run;
  }

  async #check(turn: string, into: FieldDestination): Promise<void> {
    const { before, seen } = await this.#before(turn, into);
    const answer = await this.#parts.check(into.app, turn, before);
    if (answer.marker === null) return;
    const { marker, p, candidate, run } = answer;
    await this.#queue(into, async () => {
      if (run && seen !== null && (await this.#run(turn, into, run, seen))) return;
      await this.#mark(turn, into, marker, p, candidate);
    });
  }

  async #before(turn: string, into: FieldDestination): Promise<{ before: string; seen: string | null }> {
    const read = await this.#parts.read().catch(() => null);
    if (!read || read.pid !== into.pid) return { before: '', seen: null };
    return { before: (beforeTurn(read.text, turn) ?? '').slice(-FIELD_BEFORE_TURN_CHARACTERS), seen: read.text };
  }

  async #run(turn: string, into: FieldDestination, run: CommandRun, seen: string): Promise<boolean> {
    const parts = this.#parts;
    const read = await parts.read().catch(() => null);
    if (!read || read.pid !== into.pid || read.text !== seen) return false;
    const before = beforeTurn(read.text, turn);
    if (before === null) return false;
    if (run.kind === 'snippet') {
      const typed = await parts.replace(into.pid, read.text, before + run.text).catch(() => 'gone' as const);
      if (typed === 'replaced') return true;
      console.error(`[jarvis] dictation command ${run.id} (${run.kind}) did not run`);
      return false;
    }
    const replaced = await parts.replace(into.pid, read.text, before).catch(() => 'gone' as const);
    if (replaced !== 'replaced') return false;
    if (await this.#step(into.pid, run).catch(() => false)) return true;
    console.error(`[jarvis] dictation command ${run.id} (${run.kind}) did not run`);
    await parts.replace(into.pid, before, read.text).catch(() => undefined);
    return false;
  }

  #step(pid: number, run: Exclude<CommandRun, { kind: 'snippet' }>): Promise<boolean> {
    switch (run.kind) {
      case 'send':
        return this.#parts.pressKey(pid, run.key);
      case 'url':
      case 'app':
        return this.#parts.run(run.id);
    }
  }

  async #mark(
    turn: string,
    into: FieldDestination,
    marker: string,
    p: number,
    candidate: Candidate | null,
  ): Promise<void> {
    const parts = this.#parts;
    const before = await parts.read();
    if (!before || before.pid !== into.pid || !holdsTurn(before.text, turn)) return;
    const typed = marker.trim();
    if (!(await parts.type(into.pid, marker))) return;
    const field = await this.#readMarked(into.pid, typed, turn);
    const turnId = field
      ? await parts.tell({ app: field.app, pid: field.pid, field: field.text, turn, p, candidate }).catch(() => null)
      : null;
    if (turnId === null) return this.#unmark(into.pid, typed);
    await parts.ended(turnId);
  }

  async #readMarked(pid: number, marker: string, turn: string): Promise<FieldText | null> {
    const wait = this.#parts.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
    for (let tries = 0; tries < READ_TRIES; tries += 1) {
      const read = await this.#parts.read().catch(() => null);
      if (!read || read.pid !== pid) return null;
      if (read.text.includes(marker) && holdsTurn(read.text, turn)) return read;
      await wait(READ_EVERY_MS);
    }
    return null;
  }

  async #unmark(pid: number, marker: string): Promise<void> {
    const read = await this.#parts.read().catch(() => null);
    if (!read || read.pid !== pid) return;
    const at = read.text.lastIndexOf(marker);
    if (at < 0) return;
    await this.#parts
      .replace(pid, read.text, read.text.slice(0, at) + read.text.slice(at + marker.length))
      .catch(() => undefined);
  }
}

export function heardIntoField(
  text: string,
  started: Destination,
  now: Destination,
  on: boolean,
  line: Pick<DictationLine, 'dictate'>,
): boolean {
  const goes = turnGoes(started, now, on);
  if (goes !== 'field' || started.kind !== 'field') return goes === 'nowhere';
  void line.dictate(text, started).catch(() => undefined);
  return true;
}

export class TurnEnds {
  readonly #holdMs: number;
  readonly #ended: string[] = [];
  readonly #waiting = new Map<string, (() => void)[]>();

  constructor(holdMs: number = MARKED_HOLD_MS) {
    this.#holdMs = holdMs;
  }

  event(event: { type: string; turnId?: string | null }): void {
    if (event.type !== 'turn-end' || !event.turnId) return;
    this.#ended.push(event.turnId);
    if (this.#ended.length > ENDED_KEPT) this.#ended.shift();
    for (const done of this.#waiting.get(event.turnId) ?? []) done();
    this.#waiting.delete(event.turnId);
  }

  ended(turnId: string): Promise<void> {
    if (this.#ended.includes(turnId)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#waiting.set(
          turnId,
          (this.#waiting.get(turnId) ?? []).filter((each) => each !== done),
        );
        done();
      }, this.#holdMs);
      this.#waiting.set(turnId, [...(this.#waiting.get(turnId) ?? []), done]);
    });
  }
}
