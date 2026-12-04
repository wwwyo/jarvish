// The assistant's name and how the owner calls it (the first-run steps or the settings window). The voice gives the
// calling to the transcriber as a word to hear right, the harness tells the model the name with each message, and
// either is taken off the front of a spoken answer to a question. The voice and the windows read them
// (GET /assistant).
import { Hono } from 'hono';
import { z } from 'zod';

import type { Language } from '../src/language.ts';

export interface Assistant {
  /** The assistant's name, as it is written. */
  name: string;
  /** How the owner calls it aloud, as the voice hears it (ジャービス for Jarvis). */
  calling: string;
}

export const DEFAULT_NAME = 'Jarvis';

/** The calling of the default name in each language. */
const DEFAULT_CALLING: Record<Language, string> = { en: 'Jarvis', ja: 'ジャービス' };

/** The ways the default name is called and heard, besides its calling. */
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

/** Where the choices are kept (the wrapper's Store). */
export interface AssistantKeeper {
  language(): Language;
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
  removeSetting(key: string): void;
}

const NAME_KEY = 'assistant-name';
const CALLING_KEY = 'assistant-calling';
/** Where the voice's command dictionary was kept when the voice had commands of its own; let go of. */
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

  /** The ways the assistant is called (its calling, its name, the default name's spellings), taken off an answer. */
  calls(): string[] {
    const { name, calling } = this.assistant();
    return [...new Set([calling, name, ...(name === DEFAULT_NAME ? DEFAULT_CALLS : [])])];
  }

  /** A new name or calling. A new name with no calling of its own is called by the name, unless the calling was set
   * apart from it. */
  rename(next: Partial<Assistant>): void {
    const before = this.assistant();
    const calling =
      next.calling ??
      (next.name !== undefined && before.calling === callingOf(before.name, this.#keep) ? next.name : before.calling);
    this.#keep.setSetting(NAME_KEY, next.name ?? before.name);
    this.#keep.setSetting(CALLING_KEY, calling);
  }
}

/** The calling a name has when the owner never set one apart from it. */
function callingOf(name: string, keep: AssistantKeeper): string {
  return name === DEFAULT_NAME ? DEFAULT_CALLING[keep.language()] : name;
}

/** GET answers the name and the calling; PUT changes either. */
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
