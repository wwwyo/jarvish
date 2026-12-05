import { execFile } from 'node:child_process';

import { Hono } from 'hono';
import { z } from 'zod';

import { DEFAULT_LANGUAGE, firstLanguage, isLanguage, type Language, LANGUAGES } from '../src/language.ts';

export interface LanguageStore {
  language(): Language;
  setLanguage(language: Language): void;
}

const languageBody = z.object({ language: z.custom<Language>(isLanguage) });

export type ReadAppleLanguages = () => Promise<string | null>;

const DEFAULTS = '/usr/bin/defaults';

const readAppleLanguages: ReadAppleLanguages = () =>
  new Promise((resolve) => {
    execFile(DEFAULTS, ['read', '-g', 'AppleLanguages'], { timeout: 5_000 }, (error, stdout) =>
      resolve(error ? null : stdout),
    );
  });

// oxlint-disable-next-line jarvish/no-comments
/** The language tags in what `defaults read -g AppleLanguages` prints: `("ja-JP", "en-JP")` over several lines. */
export function appleLanguages(printed: string): string[] {
  return printed
    .replace(/[()",]/g, ' ')
    .split(/\s+/)
    .filter((tag) => /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*$/.test(tag));
}

export async function macLanguage(read: ReadAppleLanguages = readAppleLanguages): Promise<Language> {
  const printed = await read().catch(() => null);
  return printed === null ? DEFAULT_LANGUAGE : firstLanguage(appleLanguages(printed));
}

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
