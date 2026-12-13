import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  APP_SETTING_KEYS,
  type AppAnswer,
  type AppCall,
  type AppSettingKey,
  type AppSettingsNow,
  type AppSettingValues,
  type SettingsCall,
} from '../src/app-settings.ts';
import { type Looked, lookedSchema } from '../src/seen.ts';
import type { Words } from './words/index.ts';

type Answered = { now: AppSettingsNow } | { look: Looked };

export type AnswerTo<C extends AppCall> = C extends { method: 'look' } ? { look: Looked } : { now: AppSettingsNow };

export type AppReply<A extends Answered = { now: AppSettingsNow }> =
  ({ ok: true } & A) | { ok: false; message: string };

export type CallApp = (call: SettingsCall) => Promise<AppReply>;

export const PANEL_SILENT = 'The panel did not answer. Check that it is open.';
export const NO_SCREEN = "No screen is connected, so the app's settings cannot be reached.";
export const PANEL_ODD = 'The panel answered something other than what was asked.';

const MODEL_ID = z.string().min(1).max(200);

export const appAnswerBody = z.union([
  z.object({
    now: z.object({
      values: z.object({ transcription_model: MODEL_ID, start_at_login: z.boolean() }),
      models: z.array(z.object({ id: MODEL_ID, name: z.string().max(200), installed: z.boolean() })).max(100),
    }),
  }),
  z.object({ look: lookedSchema }),
  z.object({ error: z.string().max(2_000) }),
]);

export interface AppEntry<K extends AppSettingKey> {
  value: z.ZodType<AppSettingValues[K]>;
  choices(now: AppSettingsNow): string;
  ask?(value: AppSettingValues[K], w: Words): { step: string; detail: string };
  applied: string;
}

export const APP_ENTRIES: { [K in AppSettingKey]: AppEntry<K> } = {
  transcription_model: {
    value: MODEL_ID,
    choices: ({ models }) => {
      const ready = models.filter((model) => model.installed).map((model) => model.id);
      const missing = models.filter((model) => !model.installed).map((model) => model.id);
      return [
        ready.join(', ') || 'none downloaded',
        missing.length > 0 ? `; downloaded first by the user in the settings window: ${missing.join(', ')}` : '',
      ].join('');
    },
    applied: 'from the next time the user speaks.',
  },
  start_at_login: {
    value: z.boolean(),
    choices: () => 'true or false',
    ask: (on, w) => ({ step: w.step.startAtLogin(on), detail: on ? w.setup.loginOn : w.setup.loginOff }),
    applied: 'from the next login.',
  },
};

export function appSettingLines(now: AppSettingsNow): string[] {
  return APP_SETTING_KEYS.map(
    (key) => `${key}: ${JSON.stringify(now.values[key])} (choices: ${APP_ENTRIES[key].choices(now)})`,
  );
}

interface Pending {
  conversationId: string;
  method: AppCall['method'];
  settle(reply: AppReply<Answered>): void;
}

interface Broadcaster {
  broadcast(conversationId: string, event: { type: 'app-call'; callId: string; call: AppCall }): number;
}

export class AppBridge {
  readonly #screens: Broadcaster;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();

  constructor(screens: Broadcaster, timeoutMs = 15_000) {
    this.#screens = screens;
    this.#timeoutMs = timeoutMs;
  }

  call<C extends AppCall>(conversationId: string, call: C): Promise<AppReply<AnswerTo<C>>> {
    const callId = randomUUID();
    return new Promise<AppReply<AnswerTo<C>>>((resolve) => {
      const timer = setTimeout(() => settle({ ok: false, message: PANEL_SILENT }), this.#timeoutMs);
      const settle = (reply: AppReply<Answered>) => {
        if (!this.#pending.delete(callId)) return;
        clearTimeout(timer);
        resolve(reply as AppReply<AnswerTo<C>>);
      };
      this.#pending.set(callId, { conversationId, method: call.method, settle });
      if (this.#screens.broadcast(conversationId, { type: 'app-call', callId, call }) === 0) {
        settle({ ok: false, message: NO_SCREEN });
      }
    });
  }

  answer(conversationId: string, callId: string, answer: AppAnswer): boolean {
    const pending = this.#pending.get(callId);
    if (!pending || pending.conversationId !== conversationId) return false;
    pending.settle(replyTo(pending.method, answer));
    return true;
  }
}

function replyTo(method: AppCall['method'], answer: AppAnswer): AppReply<Answered> {
  if ('error' in answer) return { ok: false, message: answer.error };
  if ('look' in answer !== (method === 'look')) return { ok: false, message: PANEL_ODD };
  return { ok: true, ...answer };
}
