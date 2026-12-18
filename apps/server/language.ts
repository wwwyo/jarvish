import { execFile } from 'node:child_process';

import { DEFAULT_LANGUAGE, firstLanguage, type Language } from '@navie/shared/language.ts';

export interface LanguageStore {
  language(): Language;
  setLanguage(language: Language): void;
}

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
