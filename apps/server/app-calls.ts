import { randomUUID } from 'node:crypto';

import {
  APP_SETTING_KEYS,
  type AppAnswer,
  type AppCall,
  type AppSettingKey,
  type AppSettingsNow,
  type AppSettingValues,
} from '@navie/shared/app-settings.ts';
import { z } from 'zod';

import type { Words } from './words/index.ts';

export type AppReply = { ok: true; now: AppSettingsNow } | { ok: false; message: string };

export type CallApp = (call: AppCall) => Promise<AppReply>;

export const PANEL_SILENT = 'The panel did not answer. Check that it is open.';
export const NO_SCREEN = "No screen is connected, so the app's settings cannot be reached.";

const MODEL_ID = z.string().min(1).max(200);

export const appAnswerBody = z.union([
  z.object({
    now: z.object({
      values: z.object({ transcription_model: MODEL_ID, start_at_login: z.boolean() }),
      models: z.array(z.object({ id: MODEL_ID, name: z.string().max(200), installed: z.boolean() })).max(100),
    }),
  }),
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

export type PanelFailed = { ok: false; message: string };

interface Pending<Call, Reply> {
  conversationId: string;
  call: Call;
  settle(reply: Reply | PanelFailed): void;
}

export interface Broadcaster<Type extends string, Call> {
  broadcast(conversationId: string, event: { type: Type; callId: string; call: Call }): number;
}

export class PanelCalls<Type extends string, Call, Reply> {
  readonly #screens: Broadcaster<Type, Call>;
  readonly #type: Type;
  readonly #noScreen: string;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending<Call, Reply>>();

  constructor(screens: Broadcaster<Type, Call>, type: Type, noScreen: string, timeoutMs = 15_000) {
    this.#screens = screens;
    this.#type = type;
    this.#noScreen = noScreen;
    this.#timeoutMs = timeoutMs;
  }

  call(conversationId: string, call: Call): Promise<Reply | PanelFailed> {
    const callId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({ ok: false, message: PANEL_SILENT }), this.#timeoutMs);
      const settle = (reply: Reply | PanelFailed) => {
        if (!this.#pending.delete(callId)) return;
        clearTimeout(timer);
        resolve(reply);
      };
      this.#pending.set(callId, { conversationId, call, settle });
      if (this.#screens.broadcast(conversationId, { type: this.#type, callId, call }) === 0) {
        settle({ ok: false, message: this.#noScreen });
      }
    });
  }

  answer(conversationId: string, callId: string, reply: (call: Call) => Reply | PanelFailed): boolean {
    const pending = this.#pending.get(callId);
    if (!pending || pending.conversationId !== conversationId) return false;
    pending.settle(reply(pending.call));
    return true;
  }
}

export class AppBridge {
  readonly #calls: PanelCalls<'app-call', AppCall, AppReply>;

  constructor(screens: Broadcaster<'app-call', AppCall>, timeoutMs?: number) {
    this.#calls = new PanelCalls(screens, 'app-call', NO_SCREEN, timeoutMs);
  }

  call(conversationId: string, call: AppCall): Promise<AppReply> {
    return this.#calls.call(conversationId, call);
  }

  answer(conversationId: string, callId: string, answer: AppAnswer): boolean {
    return this.#calls.answer(conversationId, callId, () => replyTo(answer));
  }
}

function replyTo(answer: AppAnswer): AppReply {
  if ('error' in answer) return { ok: false, message: answer.error };
  return { ok: true, ...answer };
}
