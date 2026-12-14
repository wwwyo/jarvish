import type { SendKey } from '../src/commands.ts';
import {
  FIELD_BEFORE_TURN_CHARACTERS,
  type FieldReplaced,
  type FieldText,
  SCREEN_AROUND_CHARACTERS,
} from '../src/field.ts';
import type { Candidate, CheckAnswer, CommandRun, Marked } from '../wrapper/dictation-check.ts';
import {
  type Destination,
  dictate,
  type Dictated,
  type DictationParts,
  type FieldDestination,
  turnGoes,
} from './dictation.ts';
import {
  asTyped,
  backspaces,
  cleared,
  linesAfter,
  linesBefore,
  screenLines,
  stillTyped,
  type TypedRow,
  typedRow,
} from './screen-turn.ts';

export const MARKED_HOLD_MS = 60_000;
const ENDED_KEPT = 20;
const READ_TRIES = 5;
const READ_EVERY_MS = 100;
const TURN_WINDOW_TIMES = 4;
const TURN_WINDOW_EXTRA = 16;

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

export type { Marked };

export interface LineParts extends DictationParts {
  read(): Promise<FieldText | null>;
  replace(pid: number, expected: string, text: string): Promise<FieldReplaced>;
  screen(): Promise<FieldText | null>;
  pressKey(pid: number, key: SendKey): Promise<boolean>;
  backspace(pid: number, count: number): Promise<boolean>;
  run(commandId: string): Promise<boolean>;
  check(app: string, turn: string, before: string): Promise<CheckAnswer>;
  tell(marked: Marked): Promise<string | null>;
  ended(turnId: string): Promise<void>;
  wait?(ms: number): Promise<void>;
}

interface OnTerminal {
  at: TypedRow;
  count: number;
}

export class DictationLine {
  readonly #parts: LineParts;
  readonly #fields = new Map<number, Promise<unknown>>();

  constructor(parts: LineParts) {
    this.#parts = parts;
  }

  dictate(text: string, into: FieldDestination): Promise<Dictated> {
    return this.#queue(into, async () => {
      const shown = into.terminal ? await this.#screen(into.pid) : null;
      let typed: string | null = null;
      const done = await dictate(text, into, {
        type: async (pid, words) => {
          const ok = await this.#parts.type(pid, words);
          if (ok) typed = words;
          return ok;
        },
      });
      if (done !== 'typed' || typed === null) return done;
      if (!into.terminal) void this.#check(typed, into).catch(() => undefined);
      else if (shown !== null) {
        const on = await this.#typedOnScreen(typed, into.pid, shown.text);
        if (on !== null) void this.#checkTerminal(typed, into, on).catch(() => undefined);
      }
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

  async #screen(pid: number): Promise<FieldText | null> {
    const read = await this.#parts.screen().catch(() => null);
    return read?.pid === pid ? read : null;
  }

  #wait(ms: number): Promise<void> {
    return this.#parts.wait ? this.#parts.wait(ms) : new Promise<void>((done) => setTimeout(done, ms));
  }

  async #typedOnScreen(turn: string, pid: number, shown: string): Promise<OnTerminal | null> {
    const count = backspaces(turn);
    if (count === null) return null;
    for (let tries = 0; tries < READ_TRIES; tries += 1) {
      const read = await this.#screen(pid);
      if (read === null) return null;
      const at = typedRow(shown, read.text, turn);
      if (at !== null) return { at, count };
      await this.#wait(READ_EVERY_MS);
    }
    return null;
  }

  async #checkTerminal(turn: string, into: FieldDestination, typed: OnTerminal): Promise<void> {
    const before = linesBefore(typed.at.screen, typed.at.start, FIELD_BEFORE_TURN_CHARACTERS);
    const answer = await this.#parts.check(into.app, turn, before);
    if (answer.marker === null) return;
    const { p, candidate, run } = answer;
    await this.#queue(into, async () => {
      const parts = this.#parts;
      const read = await this.#screen(into.pid);
      const at = read === null ? null : stillTyped(read.text, typed.at);
      if (read === null || at === null) return;
      if (run && at.clean && screenLines(read.text) === typed.at.screen) {
        return this.#runInTerminal(turn, into.pid, run, at, typed.count);
      }
      if (!(await parts.backspace(into.pid, typed.count).catch(() => false))) return;
      const out = await this.#takenOut(into.pid, at);
      const turnId = await parts
        .tell({
          kind: 'terminal',
          app: read.app,
          pid: into.pid,
          turn,
          p,
          candidate,
          cleared: out,
          before: linesBefore(at.screen, at.start, SCREEN_AROUND_CHARACTERS),
          after: linesAfter(at.screen, at.end, SCREEN_AROUND_CHARACTERS),
        })
        .catch(() => null);
      if (turnId === null && out) await parts.type(into.pid, turn).catch(() => false);
    });
  }

  async #runInTerminal(turn: string, pid: number, run: CommandRun, at: TypedRow, count: number): Promise<void> {
    const parts = this.#parts;
    if (!(await parts.backspace(pid, count).catch(() => false)) || !(await this.#takenOut(pid, at))) {
      console.error(`[jarvis] dictation command ${run.id} (${run.kind}) did not run`);
      return;
    }
    const done =
      run.kind === 'snippet'
        ? await parts.type(pid, run.text).catch(() => false)
        : await this.#step(pid, run).catch(() => false);
    if (done) return;
    console.error(`[jarvis] dictation command ${run.id} (${run.kind}) did not run`);
    await parts.type(pid, turn).catch(() => false);
  }

  async #takenOut(pid: number, at: TypedRow): Promise<boolean> {
    for (let tries = 0; tries < READ_TRIES; tries += 1) {
      const read = await this.#screen(pid);
      if (read === null) return false;
      if (cleared(read.text, at)) return true;
      await this.#wait(READ_EVERY_MS);
    }
    return false;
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
      ? await parts
          .tell({ kind: 'field', app: field.app, pid: field.pid, field: field.text, turn, p, candidate })
          .catch(() => null)
      : null;
    if (turnId === null) return this.#unmark(into.pid, typed);
    await parts.ended(turnId);
  }

  async #readMarked(pid: number, marker: string, turn: string): Promise<FieldText | null> {
    for (let tries = 0; tries < READ_TRIES; tries += 1) {
      const read = await this.#parts.read().catch(() => null);
      if (!read || read.pid !== pid) return null;
      if (read.text.includes(marker) && holdsTurn(read.text, turn)) return read;
      await this.#wait(READ_EVERY_MS);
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
