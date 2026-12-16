import {
  FIELD_MAX_CHARACTERS,
  FIELD_REPLACED,
  type FieldCall,
  type FieldReplaced,
  type FieldText,
  SELECTED_MAX_CHARACTERS,
  type WindowBounds,
} from '@meow/shared/field.ts';
import { z } from 'zod';

import { type Broadcaster, PanelCalls, type PanelFailed } from './app-calls.ts';

export const NO_FIELD_SCREEN = "No screen is connected, so the other app's field cannot be reached.";
export const READ_FIRST = 'Read the field first with field_read.';

const MAX_APP_NAME = 200;

export const fieldAnswerBody = z.union([
  z.object({
    read: z.object({
      app: z.string().max(MAX_APP_NAME),
      pid: z.number().int().positive(),
      text: z.string().max(FIELD_MAX_CHARACTERS),
    }),
  }),
  z.object({ selected: z.string().max(SELECTED_MAX_CHARACTERS).nullable() }),
  z.object({ replaced: z.enum(FIELD_REPLACED) }),
  z.object({ error: z.string().max(2_000) }),
]);

export type FieldReply =
  | { ok: true; read: FieldText }
  | { ok: true; selected: string | null }
  | { ok: true; replaced: FieldReplaced }
  | PanelFailed;

export type FieldAnswerBody = z.infer<typeof fieldAnswerBody>;

export function fieldReply(answer: FieldAnswerBody): FieldReply {
  if ('error' in answer) return { ok: false, message: answer.error };
  if ('read' in answer) return { ok: true, read: answer.read };
  if ('selected' in answer) return { ok: true, selected: answer.selected };
  return { ok: true, replaced: answer.replaced };
}

export type FieldRead = { ok: true; field: FieldText } | PanelFailed;

export type FieldWrite = { ok: true; app: string; replaced: FieldReplaced } | PanelFailed;

export interface FieldAccess {
  last(): FieldText | null;
  read(): Promise<FieldRead>;
  replace(text: string): Promise<FieldWrite>;
}

export type Selection = (pid: number, bounds: WindowBounds) => Promise<string | null>;

export class Fields {
  readonly #calls: PanelCalls<'field-call', FieldCall, FieldReply>;
  readonly #read = new Map<string, FieldText>();

  constructor(screens: Broadcaster<'field-call', FieldCall>, timeoutMs?: number) {
    this.#calls = new PanelCalls(screens, 'field-call', NO_FIELD_SCREEN, timeoutMs);
  }

  remember(conversationId: string, field: FieldText): void {
    this.#read.set(conversationId, field);
  }

  forget(conversationId: string): void {
    this.#read.delete(conversationId);
  }

  answer(conversationId: string, callId: string, answer: FieldAnswerBody): boolean {
    return this.#calls.answer(conversationId, callId, () => fieldReply(answer));
  }

  for(conversationId: string): FieldAccess {
    return {
      last: () => this.#read.get(conversationId) ?? null,
      read: () => this.#readNow(conversationId),
      replace: (text) => this.#replace(conversationId, text),
    };
  }

  selection(conversationId: string): Selection {
    return async (pid, bounds) => {
      const reply = await this.#calls.call(conversationId, { method: 'selected', pid, bounds });
      return reply.ok && 'selected' in reply ? reply.selected : null;
    };
  }

  async #readNow(conversationId: string): Promise<FieldRead> {
    const reply = await this.#calls.call(conversationId, { method: 'read' });
    if (!reply.ok) return reply;
    if (!('read' in reply)) return { ok: false, message: 'The panel answered something else.' };
    this.remember(conversationId, reply.read);
    return { ok: true, field: reply.read };
  }

  async #replace(conversationId: string, text: string): Promise<FieldWrite> {
    const read = this.#read.get(conversationId);
    if (!read) return { ok: false, message: READ_FIRST };
    const reply = await this.#calls.call(conversationId, {
      method: 'replace',
      pid: read.pid,
      expected: read.text,
      text,
    });
    if (!reply.ok) return reply;
    if (!('replaced' in reply)) return { ok: false, message: 'The panel answered something else.' };
    if (reply.replaced === 'replaced') this.remember(conversationId, { ...read, text });
    else this.forget(conversationId);
    return { ok: true, app: read.app, replaced: reply.replaced };
  }
}
