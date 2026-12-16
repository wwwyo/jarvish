import { DEFAULT_LANGUAGE, firstLanguage, isLanguage, type Language, LANGUAGES } from '@meow/shared/language.ts';
import { useEffect, useMemo, useState } from 'react';

import { settingsChanged } from '../settings.ts';
import { browserStorage, onStored, store, stored } from '../storage.ts';
import { type AssistantView, type Connection, readSettings, saveSetting } from '../wrapper.ts';
import { en, type Messages } from './en.ts';
import { ja } from './ja.ts';

export type { Language, Messages };
export type Word = { [K in keyof Messages]: Messages[K] extends string ? K : never }[keyof Messages];
export { DEFAULT_LANGUAGE, LANGUAGES };

const CATALOGS: Record<Language, Messages> = { en, ja };
const CHANGED_IN_THIS_WINDOW = 'jarvis-language';

export function messagesFor(language: Language): Messages {
  return CATALOGS[language];
}

function viewLanguages(): readonly string[] {
  return globalThis.navigator?.languages ?? [];
}

export function storedLanguage(
  storage: Pick<Storage, 'getItem'> | undefined = browserStorage(),
  languages: readonly string[] = viewLanguages(),
): Language {
  const kept = stored('jarvis.language', storage);
  return isLanguage(kept) ? kept : firstLanguage(languages);
}

export function showLanguage(language: Language): void {
  store('jarvis.language', language);
  window.dispatchEvent(new CustomEvent(CHANGED_IN_THIS_WINDOW, { detail: language }));
}

export async function followWrapper(connection: Connection): Promise<void> {
  const settings = await readSettings(connection);
  const language = settings?.language;
  if (isLanguage(language) && language !== storedLanguage()) showLanguage(language);
  const name = settings?.assistant?.name;
  if (name && name !== storedName()) showName(name);
}

export async function settingChanged(connection: Connection): Promise<void> {
  await followWrapper(connection);
  settingsChanged();
}

export async function pickLanguage(connection: Connection, language: Language): Promise<boolean> {
  const saved = await saveSetting(connection, 'language', language);
  if (!saved || !('value' in saved)) return false;
  showLanguage(saved.value);
  return true;
}

export function useLanguage(): Language {
  const [language, setCurrent] = useState(storedLanguage);
  useEffect(() => {
    const follow = (event?: Event) => {
      const picked = event instanceof CustomEvent ? event.detail : storedLanguage();
      setCurrent(isLanguage(picked) ? picked : storedLanguage());
    };
    const unstored = onStored(['jarvis.language'], follow);
    window.addEventListener(CHANGED_IN_THIS_WINDOW, follow);
    setCurrent(storedLanguage());
    return () => {
      unstored();
      window.removeEventListener(CHANGED_IN_THIS_WINDOW, follow);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return language;
}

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

export function storedName(storage: Pick<Storage, 'getItem'> | undefined = browserStorage()): string {
  return stored('jarvis.assistant-name', storage) || APP_NAME;
}

function showName(name: string): void {
  store('jarvis.assistant-name', name);
  window.dispatchEvent(new CustomEvent(NAME_CHANGED, { detail: name }));
}

export async function changeAssistant(
  connection: Connection,
  change: Partial<AssistantView>,
): Promise<AssistantView | null> {
  const saved = await saveSetting(connection, 'assistant', change);
  if (!saved || !('value' in saved)) return null;
  showName(saved.value.name);
  return saved.value;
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
    const follow = (event?: Event) => {
      setName(event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : storedName());
    };
    const unstored = onStored(['jarvis.assistant-name'], follow);
    window.addEventListener(NAME_CHANGED, follow);
    setName(storedName());
    return () => {
      unstored();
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
