import { Hono } from 'hono';
import { z } from 'zod';

import type { Language } from '../src/language.ts';

export interface Assistant {
  name: string;
  calling: string;
}

export const DEFAULT_NAME = 'Jarvis';

const DEFAULT_CALLING: Record<Language, string> = { en: 'Jarvis', ja: 'ジャービス' };

const DEFAULT_CALLS = ['ジャービス', 'ジャーヴィス', 'じゃーびす', 'Jarvis'];

const MAX_NAME = 30;

const name = z
  .string()
  .trim()
  .min(1)
  .max(MAX_NAME)
  .refine((text) => /[\p{L}\p{N}]/u.test(text));

const assistantBody = z
  .object({ name: name.optional(), calling: name.optional() })
  .refine((body) => body.name !== undefined || body.calling !== undefined);

export interface AssistantKeeper {
  language(): Language;
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
  removeSetting(key: string): void;
}

const NAME_KEY = 'assistant-name';
const CALLING_KEY = 'assistant-calling';
const GONE_KEYS = ['voice-commands', 'voice-commands-clear'];

export class AssistantNames {
  readonly #keep: AssistantKeeper;

  constructor(keep: AssistantKeeper) {
    this.#keep = keep;
    for (const key of GONE_KEYS) keep.removeSetting(key);
  }

  assistant(): Assistant {
    const name = this.#keep.setting(NAME_KEY) ?? DEFAULT_NAME;
    return { name, calling: this.#keep.setting(CALLING_KEY) ?? callingOf(name, this.#keep) };
  }

  calls(): string[] {
    const { name, calling } = this.assistant();
    return [...new Set([calling, name, ...(name === DEFAULT_NAME ? DEFAULT_CALLS : [])])];
  }

  rename(next: Partial<Assistant>): void {
    const before = this.assistant();
    const calling =
      next.calling ??
      (next.name !== undefined && before.calling === callingOf(before.name, this.#keep) ? next.name : before.calling);
    this.#keep.setSetting(NAME_KEY, next.name ?? before.name);
    this.#keep.setSetting(CALLING_KEY, calling);
  }
}

function callingOf(name: string, keep: AssistantKeeper): string {
  return name === DEFAULT_NAME ? DEFAULT_CALLING[keep.language()] : name;
}

export function assistantRoutes(names: AssistantNames): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(names.assistant()));
  app.put('/', async (c) => {
    const body = assistantBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-assistant' }, 400);
    const { name, calling } = body.data;
    names.rename({ ...(name !== undefined ? { name } : {}), ...(calling !== undefined ? { calling } : {}) });
    return c.json(names.assistant());
  });
  return app;
}
