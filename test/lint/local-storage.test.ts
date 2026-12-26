import { expect, it } from 'vitest';

import localStorage from '../../lint/local-storage.ts';
import { codeProblems } from './lint.ts';

const { elsewhere } = localStorage.meta.messages;

it.each([
  ['export const kept = localStorage.getItem("jarvis-muted");', 'apps/desktop/app/storage.ts'],
  ['window.addEventListener("storage", () => {});', 'apps/desktop/app/Settings.tsx'],
])('allows %s in %s', (code, filename) => {
  expect(codeProblems(code, filename)).toEqual([]);
});

it.each([
  ['localStorage.setItem("jarvis-muted", "yes");', 'apps/desktop/app/use-voice.ts'],
  ['export const kept = globalThis.localStorage;', 'apps/desktop/app/i18n/index.ts'],
])('refuses %s in %s', (code, filename) => {
  expect(codeProblems(code, filename)).toEqual([elsewhere]);
});
