// The languages the owner can pick for Jarvis, shared by the wrapper (which keeps the pick and tells Jarvis to
// answer in it), the app (whose words follow it) and the voice (which reads it from the wrapper). The owner
// picks one in the settings window; Jarvis does not guess it from what the owner says. A language is added with
// a line here and the app's words for it (app/i18n/).

/** Each language's own name, as the settings window shows it. */
export const LANGUAGES = { en: 'English', ja: '日本語' } as const;
export type Language = keyof typeof LANGUAGES;
export const DEFAULT_LANGUAGE: Language = 'en';

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(LANGUAGES, value);
}
