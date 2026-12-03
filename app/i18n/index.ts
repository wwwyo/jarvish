// The app's words: one catalog per language (en.ts, ja.ts), in the language the owner picked in the settings
// window, English until they pick another. The wrapper keeps the pick (it tells Jarvis and the voice too); each
// window also keeps a copy in the app's own storage, which the panel, the window for visuals and the settings
// window share, so a window shows the right words before it reaches the wrapper and all of them follow a new
// pick at once. A language is added with a catalog here and a line in src/language.ts.
import { useEffect, useState } from 'react';

import { DEFAULT_LANGUAGE, isLanguage, type Language, LANGUAGES } from '../../src/language.ts';
import { type Connection, readLanguage, saveLanguage } from '../wrapper.ts';
import { en, type Messages } from './en.ts';
import { ja } from './ja.ts';

export type { Language, Messages };
export { DEFAULT_LANGUAGE, LANGUAGES };

const CATALOGS: Record<Language, Messages> = { en, ja };
const KEY = 'jarvis.language';
/** Sent in this window, since the storage event only reaches the other windows. */
const CHANGED = 'jarvis-language';

export function messagesFor(language: Language): Messages {
  return CATALOGS[language];
}

/** The copy of the pick this window keeps, or the default when there is none (or the storage cannot be read). */
export function storedLanguage(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Language {
  try {
    const kept = storage?.getItem(KEY);
    return isLanguage(kept) ? kept : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

/** Shows the windows' words in this language (the wrapper's pick is changed with pickLanguage). */
function showLanguage(language: Language): void {
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // Kept for this window only.
  }
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: language }));
}

/** Takes the wrapper's pick, once a window reaches it, in case it changed while the app was closed. */
export async function followWrapper(connection: Connection): Promise<void> {
  const language = await readLanguage(connection);
  if (language && language !== storedLanguage()) showLanguage(language);
}

/** The owner's pick in the settings window: kept by the wrapper first, then shown. False when not kept. */
export async function pickLanguage(connection: Connection, language: Language): Promise<boolean> {
  if (!(await saveLanguage(connection, language))) return false;
  showLanguage(language);
  return true;
}

/** The language picked now, following a new pick made in any window. */
export function useLanguage(): Language {
  const [language, setCurrent] = useState(storedLanguage);
  useEffect(() => {
    const follow = (event: Event) => {
      if (event instanceof StorageEvent && event.key !== null && event.key !== KEY) return;
      const picked = event instanceof CustomEvent ? event.detail : storedLanguage();
      setCurrent(isLanguage(picked) ? picked : DEFAULT_LANGUAGE);
    };
    window.addEventListener('storage', follow);
    window.addEventListener(CHANGED, follow);
    return () => {
      window.removeEventListener('storage', follow);
      window.removeEventListener(CHANGED, follow);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return language;
}

/** The words of the language picked now. */
export function useMessages(): Messages {
  return messagesFor(useLanguage());
}
