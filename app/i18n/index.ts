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

function viewLanguages(): readonly string[] {
  return globalThis.navigator?.languages ?? [];
}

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

export function showLanguage(language: Language): void {
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // Kept for this window only.
  }
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: language }));
}

export async function followWrapper(connection: Connection): Promise<void> {
  const [language, assistant] = await Promise.all([readLanguage(connection), readAssistant(connection)]);
  if (language && language !== storedLanguage()) showLanguage(language);
  if (assistant && assistant.name !== storedName()) showName(assistant.name);
}

export async function pickLanguage(connection: Connection, language: Language): Promise<boolean> {
  if (!(await saveLanguage(connection, language))) return false;
  showLanguage(language);
  return true;
}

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

const NAME_KEY = 'jarvis.assistant-name';
const NAME_CHANGED = 'jarvis-assistant-name';
export const APP_NAME = 'Jarvis';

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

export async function changeAssistant(
  connection: Connection,
  change: Partial<AssistantView>,
): Promise<AssistantView | null> {
  const kept = await saveAssistant(connection, change);
  if (kept) showName(kept.name);
  return kept;
}

const ASSISTANT_NAME = /\bJarvis\b|ジャービス/g;

export function named(messages: Messages, name: string): Messages {
  if (name === APP_NAME) return messages;
  const rename = (text: string) => text.replace(ASSISTANT_NAME, () => name);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(messages)) {
    if (ABOUT_THE_APP.has(key as keyof Messages)) out[key] = value;
    else if (typeof value === 'string') out[key] = rename(value);
    else if (typeof value === 'function') {
      out[key] = (...args: unknown[]) => {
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

export function useAssistantName(): string {
  const [name, setName] = useState(storedName);
  useEffect(() => {
    const follow = (event: Event) => {
      if (event instanceof StorageEvent && event.key !== null && event.key !== NAME_KEY) return;
      setName(event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : storedName());
    };
    window.addEventListener('storage', follow);
    window.addEventListener(NAME_CHANGED, follow);
    setName(storedName());
    return () => {
      window.removeEventListener('storage', follow);
      window.removeEventListener(NAME_CHANGED, follow);
    };
  }, []);
  return name;
}

export function useMessages(): Messages {
  const language = useLanguage();
  const name = useAssistantName();
  return useMemo(() => named(messagesFor(language), name), [language, name]);
}
