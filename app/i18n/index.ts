// The app's words: one catalog per language (en.ts, ja.ts), in the language the owner picked in the settings
// window, or the Mac's language until they pick one. The wrapper keeps the language (it tells Jarvis and the voice
// too, and reads the Mac's); each window also keeps a copy in the app's own storage, which the panel, the window for
// visuals and the settings window share, so a window shows the right words before it reaches the wrapper and all of
// them follow a new pick at once. Before the first copy, a window goes by the languages its web view reports, until
// the wrapper answers. A language is added with a catalog here and a line in src/language.ts.
import { useEffect, useMemo, useState } from 'react';

import { DEFAULT_LANGUAGE, firstLanguage, isLanguage, type Language, LANGUAGES } from '../../src/language.ts';
import {
  type AssistantView,
  type Connection,
  readAssistant,
  readLanguage,
  saveAssistant,
  saveLanguage,
} from '../wrapper.ts';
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

/** The languages the web view reports, which follow the Mac's (none outside a browser). */
function viewLanguages(): readonly string[] {
  return globalThis.navigator?.languages ?? [];
}

/**
 * The copy of the wrapper's language this window keeps, or, when there is none (or the storage cannot be read),
 * the first of `languages` (the web view's) that Jarvis has, English when it has none of them.
 */
export function storedLanguage(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
  languages: readonly string[] = viewLanguages(),
): Language {
  try {
    const kept = storage?.getItem(KEY);
    if (isLanguage(kept)) return kept;
  } catch {
    // Not readable here: the web view's language until the wrapper answers.
  }
  return firstLanguage(languages);
}

/** Shows the windows' words in this language (the wrapper's pick is changed with pickLanguage). */
export function showLanguage(language: Language): void {
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // Kept for this window only.
  }
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: language }));
}

/** Takes the wrapper's language and the assistant's name, once a window reaches it, in case they changed while the app was closed. */
export async function followWrapper(connection: Connection): Promise<void> {
  const [language, assistant] = await Promise.all([readLanguage(connection), readAssistant(connection)]);
  if (language && language !== storedLanguage()) showLanguage(language);
  if (assistant && assistant.name !== storedName()) showName(assistant.name);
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
      setCurrent(isLanguage(picked) ? picked : storedLanguage());
    };
    window.addEventListener('storage', follow);
    window.addEventListener(CHANGED, follow);
    // A change shown between this component's first render and now reached no listener: read it once.
    setCurrent(storedLanguage());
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

// The assistant's name: the owner can rename Jarvis (the first-run steps, the settings window). The windows' words
// call it by that name, kept and shared like the language. Words about the app itself (Jarvis.app, as macOS and
// System Settings show it) keep the app's name.
const NAME_KEY = 'jarvis.assistant-name';
const NAME_CHANGED = 'jarvis-assistant-name';
export const APP_NAME = 'Jarvis';

/** The words that name the app as macOS shows it, not the assistant. */
const ABOUT_THE_APP: ReadonlySet<keyof Messages> = new Set<keyof Messages>([
  'micNotAllowed',
  'modelUnavailable',
  'signInNotInstalled',
  'accessLoginFailed',
  'guideMacHint',
  'guideMicPrompt',
  'guideFolderPrompt',
  'guideLoginBody',
  'accessFoldersRefused',
  'accessFoldersUnknown',
]);

export function storedName(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): string {
  try {
    const kept = storage?.getItem(NAME_KEY);
    if (kept) return kept;
  } catch {
    // Not readable here: the app's name until the wrapper answers.
  }
  return APP_NAME;
}

function showName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Kept for this window only.
  }
  window.dispatchEvent(new CustomEvent(NAME_CHANGED, { detail: name }));
}

/** A new name or calling, kept by the wrapper first, then shown. Null when not kept. */
export async function changeAssistant(
  connection: Connection,
  change: Partial<AssistantView>,
): Promise<AssistantView | null> {
  const kept = await saveAssistant(connection, change);
  if (kept) showName(kept.name);
  return kept;
}

/** How the catalogs write the assistant's name: Jarvis, and ジャービス in Japanese. */
const ASSISTANT_NAME = /\bJarvis\b|ジャービス/g;

/**
 * The words with the assistant called by `name`, except those about the app itself. Only the catalog's own words are
 * renamed: what a message is given (a phrase the owner added, a name) stays as it was given.
 */
export function named(messages: Messages, name: string): Messages {
  if (name === APP_NAME) return messages;
  const rename = (text: string) => text.replace(ASSISTANT_NAME, () => name);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(messages)) {
    if (ABOUT_THE_APP.has(key as keyof Messages)) out[key] = value;
    else if (typeof value === 'string') out[key] = rename(value);
    else if (typeof value === 'function') {
      out[key] = (...args: unknown[]) => {
        // Each given text goes in as a mark the renaming cannot touch, and comes back after it.
        const given: string[] = [];
        const mark = (text: string) => `\uE000${given.push(text) - 1}\uE001`;
        const marked = args.map((arg) =>
          typeof arg === 'string'
            ? mark(arg)
            : Array.isArray(arg)
              ? arg.map((each: unknown) => (typeof each === 'string' ? mark(each) : each))
              : arg,
        );
        const say = value as (...a: unknown[]) => unknown;
        const said: unknown = say(...marked);
        if (typeof said !== 'string') return said;
        // No given text in the words: what was given chose which words (a code), so it is chosen again as given.
        if (!/\uE000\d+\uE001/.test(said)) {
          const chosen: unknown = say(...args);
          return typeof chosen === 'string' ? rename(chosen) : chosen;
        }
        return rename(said).replace(/\uE000(\d+)\uE001/g, (_, at: string) => given[Number(at)] ?? '');
      };
    } else out[key] = value;
  }
  return out as unknown as Messages;
}

/** The assistant's name now, following a new one given in any window. */
export function useAssistantName(): string {
  const [name, setName] = useState(storedName);
  useEffect(() => {
    const follow = (event: Event) => {
      if (event instanceof StorageEvent && event.key !== null && event.key !== NAME_KEY) return;
      setName(event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : storedName());
    };
    window.addEventListener('storage', follow);
    window.addEventListener(NAME_CHANGED, follow);
    // A name given between this component's first render and now reached no listener: read it once.
    setName(storedName());
    return () => {
      window.removeEventListener('storage', follow);
      window.removeEventListener(NAME_CHANGED, follow);
    };
  }, []);
  return name;
}

/** The words of the language picked now, calling the assistant by its name. */
export function useMessages(): Messages {
  const language = useLanguage();
  const name = useAssistantName();
  return useMemo(() => named(messagesFor(language), name), [language, name]);
}
