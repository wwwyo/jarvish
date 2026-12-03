// The languages the owner can pick for Jarvis, shared by the wrapper (which keeps the pick and tells Jarvis to
// answer in it), the app (whose words follow it) and the voice (which reads it from the wrapper). Until the owner
// picks one in the settings window, Jarvis takes the Mac's language (macLanguage in wrapper/language.ts): the
// first of the Mac's preferred languages that Jarvis has, or English when it has none of them. It is never
// guessed from what the owner says. A language is added with a line here and the app's words for it (app/i18n/).

/** Each language's own name, as the settings window shows it. */
export const LANGUAGES = { en: 'English', ja: '日本語' } as const;
export type Language = keyof typeof LANGUAGES;
/** The language when nothing else gives one: neither the owner's pick nor the Mac's languages. */
export const DEFAULT_LANGUAGE: Language = 'en';

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(LANGUAGES, value);
}

/**
 * The first of these language tags (in order of preference, such as `ja-JP` or `en_US`) that Jarvis has, or the
 * default when it has none of them.
 */
export function firstLanguage(tags: readonly string[]): Language {
  for (const tag of tags) {
    const code = tag.trim().split(/[-_]/)[0]?.toLowerCase();
    if (isLanguage(code)) return code;
  }
  return DEFAULT_LANGUAGE;
}
