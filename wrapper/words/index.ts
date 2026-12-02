// The wrapper's words for the owner, in the language they picked in the settings window (src/language.ts).
import type { Language } from '../../src/language.ts';
import { en, type Words } from './en.ts';
import { ja } from './ja.ts';

export type { Words };
export { en, ja };

const WORDS: Record<Language, Words> = { en, ja };

export function wordsFor(language: Language): Words {
  return WORDS[language];
}
