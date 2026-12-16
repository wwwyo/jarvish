import type { SendKey } from '@meow/shared/commands.ts';

import type { CommandRun } from '../../server/voice-commands.ts';
import { type Destination, dictate, type Dictated, type FieldDestination, turnGoes } from './dictation.ts';

export interface LineParts {
  type(pid: number, text: string): Promise<boolean>;
  pressKey(pid: number, key: SendKey): Promise<boolean>;
  check(said: string): Promise<CommandRun | null>;
  open(commandId: string): Promise<boolean>;
}

export class DictationLine {
  readonly #parts: LineParts;
  #queue: Promise<unknown> = Promise.resolve();
  #last: FieldDestination | null = null;

  constructor(parts: LineParts) {
    this.#parts = parts;
  }

  dictate(text: string, into: FieldDestination): Promise<Dictated> {
    return this.#then(async () => {
      const done = await dictate(text, into, this.#parts);
      if (done === 'typed') this.#last = into;
      return done;
    });
  }

  async command(said: string): Promise<boolean> {
    const run = await this.#parts.check(said).catch(() => null);
    if (run === null) return false;
    const ran = await this.#step(run).catch(() => false);
    if (!ran) console.error(`[jarvis] voice command ${run.id} (${run.kind}) did not run`);
    return ran;
  }

  #step(run: CommandRun): Promise<boolean> {
    switch (run.kind) {
      case 'url':
      case 'app':
        return this.#parts.open(run.id);
      case 'send':
        return this.#intoLast((pid) => this.#parts.pressKey(pid, run.key));
      case 'snippet':
        return this.#intoLast((pid) => this.#parts.type(pid, run.text));
    }
  }

  #intoLast(step: (pid: number) => Promise<boolean>): Promise<boolean> {
    return this.#then(async () => (this.#last === null ? false : step(this.#last.pid)));
  }

  #then<T>(step: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(step);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

export function heardIntoField(
  text: string,
  held: Destination | null,
  on: boolean,
  line: Pick<DictationLine, 'dictate'>,
): boolean {
  const goes = turnGoes(held, on);
  if (goes !== 'field' || held?.kind !== 'field') return goes === 'nowhere';
  void line.dictate(text, held).catch(() => undefined);
  return true;
}
