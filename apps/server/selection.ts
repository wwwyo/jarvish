import { SELECTED_MAX_CHARACTERS, type SelectionCall, type WindowBounds } from '@navie/shared/selection.ts';
import { z } from 'zod';

import { type Broadcaster, PanelCalls, type PanelFailed } from './app-calls.ts';

export const NO_SELECTION_SCREEN = "No screen is connected, so the other app's selection cannot be read.";

export const selectionAnswerBody = z.union([
  z.object({ selected: z.string().max(SELECTED_MAX_CHARACTERS).nullable() }),
  z.object({ error: z.string().max(2_000) }),
]);

export type SelectionAnswerBody = z.infer<typeof selectionAnswerBody>;

type SelectionReply = { ok: true; selected: string | null } | PanelFailed;

export type Selection = (pid: number, bounds: WindowBounds) => Promise<string | null>;

export class Selections {
  readonly #calls: PanelCalls<'selection-call', SelectionCall, SelectionReply>;

  constructor(screens: Broadcaster<'selection-call', SelectionCall>, timeoutMs?: number) {
    this.#calls = new PanelCalls(screens, 'selection-call', NO_SELECTION_SCREEN, timeoutMs);
  }

  answer(conversationId: string, callId: string, answer: SelectionAnswerBody): boolean {
    return this.#calls.answer(conversationId, callId, () =>
      'error' in answer ? { ok: false, message: answer.error } : { ok: true, selected: answer.selected },
    );
  }

  selection(conversationId: string): Selection {
    return async (pid, bounds) => {
      const reply = await this.#calls.call(conversationId, { pid, bounds });
      return reply.ok ? reply.selected : null;
    };
  }
}
