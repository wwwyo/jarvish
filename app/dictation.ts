import { invoke } from '@tauri-apps/api/core';

import type { FieldAnswer, FieldCall, FieldReplaced, FieldText } from '../src/field.ts';
import { browserStorage, type KeptStorage, store, stored } from './storage.ts';
import { corrected, type Word } from './voice-words.ts';

export type Destination =
  { kind: 'jarvis' } | { kind: 'secure'; app: string } | { kind: 'field'; app: string; pid: number; terminal: boolean };

export type FieldDestination = Extract<Destination, { kind: 'field' }>;

export type HeardGoes = 'jarvis' | 'field' | 'nowhere';

export type Dictated = 'sent' | 'typed' | 'missed';

export const JARVIS: Destination = { kind: 'jarvis' };
export const DESTINATION_EVERY_MS = 500;

const SEND_WORDS = new Set(['送信', 'send']);
const FILLER =
  /(?<=^|[\s、。,.!?！？])(?:えーっと|えーと|えっと|ええと|えー+|あのー+|あの|そのー+|um+|uh+|erm|hmm+)(?=$|[\s、。,.!?！？])[、,]?\s*/giu;

export function withoutFillers(text: string): string {
  return text.replace(FILLER, '').replace(/\s+/g, ' ').trim();
}

export function isSendCommand(text: string): boolean {
  return SEND_WORDS.has(
    text
      .normalize('NFKC')
      .replace(/[\s\p{P}]/gu, '')
      .toLowerCase(),
  );
}

export function heardGoes(destination: Destination, on: boolean): HeardGoes {
  if (!on || destination.kind === 'jarvis') return 'jarvis';
  return destination.kind === 'field' ? 'field' : 'nowhere';
}

export function turnGoes(started: Destination, now: Destination, on: boolean): HeardGoes {
  if (now.kind === 'secure') return 'nowhere';
  return heardGoes(started, on);
}

export function sameDestination(a: Destination, b: Destination): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'jarvis' || b.kind === 'jarvis') return true;
  if (a.kind === 'secure' || b.kind === 'secure') return a.app === b.app;
  return a.app === b.app && a.pid === b.pid && a.terminal === b.terminal;
}

export interface DictationParts {
  type(pid: number, text: string): Promise<boolean>;
  pressReturn(pid: number): Promise<boolean>;
}

export async function dictate(
  text: string,
  destination: FieldDestination,
  words: Word[],
  parts: DictationParts,
): Promise<Dictated> {
  if (isSendCommand(text)) return (await parts.pressReturn(destination.pid).catch(() => false)) ? 'sent' : 'missed';
  const typed = withoutFillers(corrected(text, words));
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

export function dictationType(pid: number, text: string): Promise<boolean> {
  return invoke<boolean>('dictation_type', { pid, text });
}

export function dictationPressReturn(pid: number): Promise<boolean> {
  return invoke<boolean>('dictation_press_return', { pid });
}

export const NO_FIELD =
  'No text field of another app has the keyboard focus, or its app has not shown the field to Accessibility yet: if the user is in a field, read again in a moment.';
export const SECURE_FIELD = 'A password field has the keyboard focus. It is never read or written.';
export const TERMINAL_FIELD = 'A terminal has the keyboard focus, not a text field.';

export interface FieldParts {
  destination(): Promise<Destination>;
  read(): Promise<FieldText | null>;
  replace(pid: number, expected: string, text: string): Promise<FieldReplaced>;
}

export const NATIVE_FIELD: FieldParts = {
  destination: dictationDestination,
  read: () => invoke<FieldText | null>('dictation_field_read'),
  replace: (pid, expected, text) => invoke<FieldReplaced>('dictation_field_replace', { pid, expected, text }),
};

export async function answerFieldCall(call: FieldCall, parts: FieldParts = NATIVE_FIELD): Promise<FieldAnswer> {
  try {
    if (call.method === 'replace') return { replaced: await parts.replace(call.pid, call.expected, call.text) };
    const destination = await parts.destination();
    if (destination.kind === 'secure') return { error: SECURE_FIELD };
    if (destination.kind === 'field' && destination.terminal) return { error: TERMINAL_FIELD };
    const read = await parts.read();
    return read ? { read } : { error: NO_FIELD };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
