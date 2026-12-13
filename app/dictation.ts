import { invoke } from '@tauri-apps/api/core';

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
