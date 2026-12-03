// The language Jarvis answers in: the owner picks it in the settings window, and until they do it is the Mac's
// language (macLanguage, read once when the wrapper starts). It is never guessed from what they say. It is kept
// here so every part reads the same language: the harness is told it with each message, the app shows its words
// in it, and the voice reads it (GET /language) to know which language it hears and speaks.
import { execFile } from 'node:child_process';

import { Hono } from 'hono';
import { z } from 'zod';

import { DEFAULT_LANGUAGE, firstLanguage, isLanguage, type Language, LANGUAGES } from '../src/language.ts';

/** Where the pick is kept (the wrapper's Store). */
export interface LanguageStore {
  /** The owner's pick, or the Mac's language until they pick one. */
  language(): Language;
  setLanguage(language: Language): void;
}

const languageBody = z.object({ language: z.custom<Language>(isLanguage) });

/** Reads the Mac's preferred languages as `defaults` prints them, or null when it cannot (not a Mac). */
export type ReadAppleLanguages = () => Promise<string | null>;

const DEFAULTS = '/usr/bin/defaults';

const readAppleLanguages: ReadAppleLanguages = () =>
  new Promise((resolve) => {
    execFile(DEFAULTS, ['read', '-g', 'AppleLanguages'], { timeout: 5_000 }, (error, stdout) =>
      resolve(error ? null : stdout),
    );
  });

/** The language tags in what `defaults read -g AppleLanguages` prints: `("ja-JP", "en-JP")` over several lines. */
export function appleLanguages(printed: string): string[] {
  return printed
    .replace(/[()",]/g, ' ')
    .split(/\s+/)
    .filter((tag) => /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*$/.test(tag));
}

/**
 * The Mac's language: the first of its preferred languages (System Settings, Language & Region) that Jarvis has,
 * or English when it has none of them or they cannot be read.
 */
export async function macLanguage(read: ReadAppleLanguages = readAppleLanguages): Promise<Language> {
  const printed = await read().catch(() => null);
  return printed === null ? DEFAULT_LANGUAGE : firstLanguage(appleLanguages(printed));
}

/** GET answers the pick and the languages there are; PUT keeps a new pick. app.ts checks the token first. */
export function languageRoutes(store: LanguageStore): Hono {
  const app = new Hono();
  const answer = () => ({ language: store.language(), languages: LANGUAGES });
  app.get('/', (c) => c.json(answer()));
  app.put('/', async (c) => {
    const body = languageBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `language must be one of ${Object.keys(LANGUAGES).join(', ')}` }, 400);
    store.setLanguage(body.data.language);
    return c.json(answer());
  });
  return app;
}
