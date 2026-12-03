import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { firstLanguage } from '../../src/language.ts';
import { appleLanguages, macLanguage } from '../../wrapper/language.ts';
import { Store } from '../../wrapper/store.ts';

const store = (defaultLanguage?: 'en' | 'ja') =>
  new Store(join(mkdtempSync(join(tmpdir(), 'jarvis-language-')), 'jarvis.sqlite'), { defaultLanguage });

describe('the language until the owner picks one', () => {
  it('is the first of the preferred languages that Jarvis has', () => {
    expect(firstLanguage(['ja-JP', 'en-US'])).toBe('ja');
    expect(firstLanguage(['en_GB', 'ja'])).toBe('en');
    expect(firstLanguage(['zh-Hans-JP', 'JA-jp'])).toBe('ja');
    expect(firstLanguage(['fr-FR', 'de'])).toBe('en');
    expect(firstLanguage([])).toBe('en');
  });

  it('reads the Mac’s preferred languages as defaults prints them', () => {
    expect(appleLanguages('(\n    "ja-JP",\n    "en-JP"\n)\n')).toEqual(['ja-JP', 'en-JP']);
    expect(appleLanguages('(\n    en,\n    "zh-Hans-JP"\n)\n')).toEqual(['en', 'zh-Hans-JP']);
    expect(appleLanguages('')).toEqual([]);
  });

  it('is the Mac’s language, or English when it cannot be read', async () => {
    expect(await macLanguage(async () => '(\n    "ja-JP",\n    "en-US"\n)\n')).toBe('ja');
    expect(await macLanguage(async () => '(\n    "fr-FR",\n    "ja-JP"\n)\n')).toBe('ja');
    expect(await macLanguage(async () => '(\n    "fr-FR"\n)\n')).toBe('en');
    expect(await macLanguage(async () => null)).toBe('en');
    expect(await macLanguage(() => Promise.reject(new Error('no defaults')))).toBe('en');
  });

  it('gives way to the owner’s pick in the store', () => {
    const kept = store('ja');
    expect(kept.language()).toBe('ja');
    kept.setLanguage('en');
    expect(kept.language()).toBe('en');
    expect(store().language()).toBe('en');
  });
});
