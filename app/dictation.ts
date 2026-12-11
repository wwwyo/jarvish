import { invoke } from '@tauri-apps/api/core';

import type { DictationRequest } from '../wrapper/dictation.ts';
import { browserStorage, type KeptStorage, store, stored } from './storage.ts';
import { corrected, type Word } from './voice-words.ts';

export type Destination =
  { kind: 'jarvis' } | { kind: 'secure'; app: string } | { kind: 'field'; app: string; pid: number; terminal: boolean };

export type FieldDestination = Extract<Destination, { kind: 'field' }>;

export interface FieldContext {
  window?: string | null;
  label?: string | null;
  before?: string | null;
}

export type HeardGoes = 'jarvis' | 'field' | 'nowhere';

export type Dictated = 'sent' | 'typed' | 'missed';

export const JARVIS: Destination = { kind: 'jarvis' };
export const DESTINATION_EVERY_MS = 500;

const SEND_WORDS = new Set(['送信', 'send']);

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

export function dictationContext(destination: FieldDestination, found: FieldContext): DictationRequest['context'] {
  if (destination.terminal) return { app: destination.app, terminal: true };
  return {
    app: destination.app,
    terminal: false,
    ...(found.window ? { window: found.window } : {}),
    ...(found.label ? { label: found.label } : {}),
    ...(found.before ? { before: found.before } : {}),
  };
}

export interface DictationParts {
  context(pid: number): Promise<FieldContext>;
  tidy(text: string, context: DictationRequest['context']): Promise<string>;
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
  const fixed = corrected(text, words);
  const found = destination.terminal ? {} : await parts.context(destination.pid).catch(() => ({}));
  const tidied = await parts.tidy(fixed, dictationContext(destination, found)).catch(() => fixed);
  return (await parts.type(destination.pid, tidied).catch(() => false)) ? 'typed' : 'missed';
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

export function dictationFieldContext(pid: number): Promise<FieldContext> {
  return invoke<FieldContext>('dictation_context', { pid });
}

export function dictationType(pid: number, text: string): Promise<boolean> {
  return invoke<boolean>('dictation_type', { pid, text });
}

export function dictationPressReturn(pid: number): Promise<boolean> {
  return invoke<boolean>('dictation_press_return', { pid });
}
