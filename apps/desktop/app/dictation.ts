import type { SendKey } from '@meow/shared/commands.ts';
import { type HeldKey, macKeyCodes } from '@meow/shared/dictation-key.ts';
import type { FieldAnswer, FieldCall, FieldReplaced, FieldText, WindowBounds } from '@meow/shared/field.ts';
import { invoke } from '@tauri-apps/api/core';

import { browserStorage, type KeptStorage, store, stored } from './storage.ts';

export type Destination =
  { kind: 'jarvis' } | { kind: 'secure'; app: string } | { kind: 'field'; app: string; pid: number; terminal: boolean };

export type FieldDestination = Extract<Destination, { kind: 'field' }>;

export type HeardGoes = 'jarvis' | 'field' | 'nowhere';

export type Dictated = 'typed' | 'missed';

export const JARVIS: Destination = { kind: 'jarvis' };
export const HELD_GRACE_MS = 500;

const FILLER =
  /(?<=^|[\s、。,.!?！？])(?:えーっと|えーと|えっと|ええと|えー+|あのー+|あの|そのー+|um+|uh+|erm|hmm+)(?=$|[\s、。,.!?！？])[、,]?\s*/giu;

export function withoutFillers(text: string): string {
  return text.replace(FILLER, '').replace(/\s+/g, ' ').trim();
}

export function turnGoes(held: Destination | null, on: boolean): HeardGoes {
  if (!on || held === null || held.kind === 'jarvis') return 'jarvis';
  return held.kind === 'field' ? 'field' : 'nowhere';
}

export type Heading = Destination | 'unsettled' | null;

export function heardShown(text: string, heading: Heading, on: boolean): string | null {
  if (text === '' || (on && heading === 'unsettled')) return null;
  return turnGoes(heading === 'unsettled' ? null : heading, on) === 'jarvis' ? text : null;
}

export class DictationKey {
  readonly #graceMs: number;
  #held: Promise<Destination> | null = null;
  #released: { into: Promise<Destination>; at: number } | null = null;
  #turn: Promise<Destination> | null = null;
  #talking = false;
  readonly #settled = new WeakMap<Promise<Destination>, Destination>();

  constructor(graceMs: number = HELD_GRACE_MS) {
    this.#graceMs = graceMs;
  }

  pressed(into: Promise<Destination>): void {
    into.then(
      (destination) => this.#settled.set(into, destination),
      () => undefined,
    );
    this.#held = into;
    this.#released = null;
    if (this.#talking) this.#turn = into;
  }

  released(at: number): void {
    if (this.#held) this.#released = { into: this.#held, at };
    this.#held = null;
  }

  started(at: number): void {
    this.#talking = true;
    const recent = this.#released && at - this.#released.at <= this.#graceMs ? this.#released.into : null;
    this.#turn = this.#held ?? this.#turn ?? recent;
  }

  heading(): Heading {
    const into = this.#turn ?? this.#held;
    return into ? (this.#settled.get(into) ?? 'unsettled') : null;
  }

  ended(): Promise<Destination> | null {
    const turn = this.#turn;
    this.#turn = null;
    this.#talking = false;
    return turn;
  }

  cut(): void {
    this.ended();
    this.#released = null;
  }
}

export interface DictationParts {
  type(pid: number, text: string): Promise<boolean>;
}

export async function dictate(text: string, destination: FieldDestination, parts: DictationParts): Promise<Dictated> {
  const typed = withoutFillers(text);
  if (typed === '') return 'missed';
  return (await parts.type(destination.pid, typed).catch(() => false)) ? 'typed' : 'missed';
}

export async function carryDictation(
  save: (on: boolean) => Promise<boolean>,
  storage: KeptStorage | undefined = browserStorage(),
): Promise<void> {
  const kept = stored('jarvis-dictation', storage);
  if (kept === null) return;
  if (kept === 'off' && !(await save(false))) return;
  store('jarvis-dictation', null, storage);
}

export function dictationDestination(): Promise<Destination> {
  return invoke<Destination>('dictation_destination');
}

export function dictationKeySet(keys: readonly HeldKey[]): Promise<void> {
  return invoke<void>('dictation_key_set', { keys: macKeyCodes(keys) });
}

export function dictationType(pid: number, text: string): Promise<boolean> {
  return invoke<boolean>('dictation_type', { pid, text });
}

export function dictationPressKey(pid: number, key: SendKey): Promise<boolean> {
  return invoke<boolean>('dictation_press_key', { pid, key });
}

export const NO_FIELD =
  'No text field of another app has the keyboard focus, or its app has not shown the field to Accessibility yet: if the user is in a field, read again in a moment.';
export const SECURE_FIELD = 'A password field has the keyboard focus. It is never read or written.';
export const TERMINAL_FIELD = 'A terminal has the keyboard focus, not a text field.';

export interface FieldParts {
  destination(): Promise<Destination>;
  read(): Promise<FieldText | null>;
  selected(pid: number, bounds: WindowBounds): Promise<string | null>;
  replace(pid: number, expected: string, text: string): Promise<FieldReplaced>;
}

export const NATIVE_FIELD: FieldParts = {
  destination: dictationDestination,
  read: () => invoke<FieldText | null>('dictation_field_read'),
  selected: (pid, bounds) => invoke<string | null>('dictation_field_selected', { pid, bounds }),
  replace: (pid, expected, text) => invoke<FieldReplaced>('dictation_field_replace', { pid, expected, text }),
};

export async function answerFieldCall(call: FieldCall, parts: FieldParts = NATIVE_FIELD): Promise<FieldAnswer> {
  try {
    if (call.method === 'replace') return { replaced: await parts.replace(call.pid, call.expected, call.text) };
    if (call.method === 'selected') return { selected: await parts.selected(call.pid, call.bounds) };
    const destination = await parts.destination();
    if (destination.kind === 'secure') return { error: SECURE_FIELD };
    if (destination.kind === 'field' && destination.terminal) return { error: TERMINAL_FIELD };
    const read = await parts.read();
    return read ? { read } : { error: NO_FIELD };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
