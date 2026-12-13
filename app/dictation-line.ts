import type { FieldText } from '../src/field.ts';
import type { CheckAnswer, MarkedTurn } from '../wrapper/dictation-check.ts';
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

export type Marked = Omit<MarkedTurn, 'key'>;

export interface LineParts extends DictationParts {
  read(): Promise<FieldText | null>;
  check(app: string, turn: string): Promise<CheckAnswer>;
  tell(marked: Marked): Promise<string | null>;
  ended(turnId: string): Promise<void>;
  wait?(ms: number): Promise<void>;
}

export class DictationLine {
  readonly #parts: LineParts;
  #last: Promise<unknown> = Promise.resolve();

  constructor(parts: LineParts) {
    this.#parts = parts;
  }

  dictate(text: string, into: FieldDestination): Promise<Dictated> {
    const run = this.#last.then(() => this.#run(text, into));
    this.#last = run.catch(() => undefined);
    return run;
  }

  async #run(text: string, into: FieldDestination): Promise<Dictated> {
    let typed: string | null = null;
    const done = await dictate(text, into, {
      pressReturn: (pid) => this.#parts.pressReturn(pid),
      type: async (pid, words) => {
        const ok = await this.#parts.type(pid, words);
        if (ok) typed = words;
        return ok;
      },
    });
    if (done === 'typed' && typed !== null && !into.terminal) await this.#check(typed, into).catch(() => undefined);
    return done;
  }

  async #check(turn: string, into: FieldDestination): Promise<void> {
    const parts = this.#parts;
    const answer = await parts.check(into.app, turn);
    if (answer.marker === null) return;
    if (!(await parts.type(into.pid, answer.marker))) return;
    const field = await this.#readMarked(into.pid, answer.marker.trim());
    if (!field) return;
    const turnId = await parts.tell({ app: field.app, pid: field.pid, field: field.text, turn, p: answer.p });
    if (turnId !== null) await parts.ended(turnId);
  }

  async #readMarked(pid: number, marker: string): Promise<FieldText | null> {
    const wait = this.#parts.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
    let read: FieldText | null = null;
    for (let tries = 0; tries < READ_TRIES; tries += 1) {
      read = await this.#parts.read();
      if (!read || read.pid !== pid) return null;
      if (read.text.includes(marker)) return read;
      await wait(READ_EVERY_MS);
    }
    return read;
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
