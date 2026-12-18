import type { Language } from '@navie/shared/language.ts';

import { en, type Words } from './en.ts';
import { ja } from './ja.ts';

export type { Words };
export { en, ja };

const WORDS: Record<Language, Words> = { en, ja };

export function wordsFor(language: Language): Words {
  return WORDS[language];
}
