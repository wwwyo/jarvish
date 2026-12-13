import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { Store } from '../../wrapper/store.ts';
import { heardWordsNote, keepWord, spelledAsWords } from '../../wrapper/vocabulary.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function path(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-vocabulary-'));
  dirs.push(dir);
  return join(dir, 'jarvis.sqlite');
}

describe('the speech vocabulary', () => {
  it('keeps a word with its readings in kana, and refuses a reading that is not kana', () => {
    const store = new Store(path());
    expect(keepWord(store, { word: 'PRD', readings: ['ピーアールディー', 'ピーアールディー', 'PRD'] })).toBe(
      'bad-word',
    );
    expect(keepWord(store, { word: 'PRD', readings: ['ピーアールディー', 'ピーアールディー'] })).toBe('added');
    expect(store.words()).toEqual([{ word: 'PRD', readings: ['ピーアールディー'] }]);
    expect(keepWord(store, { word: 'PRD', readings: ['ぴーあーるでぃー'] })).toBe('fixed');
    expect(keepWord(store, { word: '風土記', readings: Array.from({ length: 21 }, () => 'ふどき') })).toBe('bad-word');
    expect(store.words()).toEqual([{ word: 'PRD', readings: ['ぴーあーるでぃー'] }]);
    store.close();
  });

  it('folds the mishearings a word kept before into its readings when they are kana, and drops the rest', () => {
    const file = path();
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE vocabulary (word TEXT PRIMARY KEY, readings TEXT NOT NULL DEFAULT '[]', mistakes TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
      INSERT INTO vocabulary VALUES ('風土記', '["ふどき"]', '["フドキ","不動機","ふどき"]', 'x'), ('Jarvis', '[]', '["Jervis"]', 'x'), ('壊れ', 'no', 'no', 'x');`);
    old.close();

    const store = new Store(file);
    expect(store.words()).toEqual([
      { word: '風土記', readings: ['ふどき', 'フドキ'] },
      { word: 'Jarvis', readings: [] },
      { word: '壊れ', readings: [] },
    ]);
    store.setWord('風土記', ['ふどき']);
    store.close();
    const again = new Store(file);
    expect(again.words()[0]).toEqual({ word: '風土記', readings: ['ふどき'] });
    again.close();
  });

  it('keeps only kana readings, at most 20, in a vocabulary from before the mishearings were kept apart', () => {
    const file = path();
    const old = new DatabaseSync(file);
    const many = JSON.stringify(Array.from({ length: 22 }, (_, i) => `ふどき${'あ'.repeat(i)}`));
    old.exec(`CREATE TABLE vocabulary (word TEXT PRIMARY KEY, readings TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
      INSERT INTO vocabulary VALUES ('風土記', '["ふどき","不動機"]', 'x'), ('多い', '${many}', 'x');`);
    old.close();

    const store = new Store(file);
    expect(store.words()[0]).toEqual({ word: '風土記', readings: ['ふどき'] });
    expect(store.words()[1]?.readings).toHaveLength(20);
    expect(keepWord(store, { word: '多い', readings: store.words()[1]?.readings.slice(1) })).toBe('fixed');
    store.close();
  });

  it('spells the vocabulary words said by their readings, to check a tidied text or an answer', () => {
    const words = [
      { word: 'PRD', readings: ['ぴーあーるでぃー'] },
      { word: 'ふどき帳', readings: ['ふどき'] },
    ];
    expect(spelledAsWords('ピーアールディーとふどきを見て', words)).toBe('PRDとふどき帳を見て');
    expect(spelledAsWords('PRD を見て', words)).toBe('PRD を見て');
    expect(spelledAsWords('ふどきを見て', [...words, { word: '風土記', readings: ['フドキ'] }])).toBe('ふどきを見て');
  });

  it('tells Jarvis which words of the vocabulary a heard turn may mean, by their readings in either kana', () => {
    const words = [
      { word: 'PRD', readings: ['ぴーあーるでぃー'] },
      { word: '風土記', readings: ['ふどき'] },
      { word: 'Jarvis', readings: [] },
    ];
    expect(heardWordsNote('ピーアールディーを見て', words)).toBe(
      `[Jarvis] Speech recognition wrote these words. In the user's vocabulary, "PRD" is said "ぴーあーるでぃー". Where the sound and the context fit, the user meant that word.`,
    );
    expect(heardWordsNote('PRD を見て', words)).toBeNull();
  });
});
