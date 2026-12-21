import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { Store } from '../store.ts';
import { keepWord } from '../vocabulary.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function path(): string {
  const dir = mkdtempSync(join(tmpdir(), 'navie-vocabulary-'));
  dirs.push(dir);
  return join(dir, 'jarvis.sqlite');
}

describe('the speech vocabulary', () => {
  it('keeps a word with its one reading in kana, and refuses a reading that is not kana', () => {
    const store = new Store(path());
    expect(keepWord(store, { word: 'PRD', reading: 'PRD' })).toBe('bad-word');
    expect(keepWord(store, { word: 'PRD', reading: 'ピーアールディー' })).toBe('added');
    expect(store.words()).toEqual([{ word: 'PRD', reading: 'ピーアールディー' }]);
    expect(keepWord(store, { word: 'PRD', reading: 'ぴーあーるでぃー' })).toBe('fixed');
    expect(keepWord(store, { word: '風土記', reading: '不動機' })).toBe('bad-word');
    expect(keepWord(store, { word: 'ふどき', reading: 'ふどき' })).toBe('added');
    expect(store.words()).toEqual([{ word: 'PRD', reading: 'ぴーあーるでぃー' }, { word: 'ふどき' }]);
    expect(keepWord(store, { word: 'PRD' })).toBe('fixed');
    expect(store.words()[0]).toEqual({ word: 'PRD' });
    store.close();
  });

  it('keeps the first kana reading of a word that kept several, and drops its mishearings', () => {
    const file = path();
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE vocabulary (word TEXT PRIMARY KEY, readings TEXT NOT NULL DEFAULT '[]', mistakes TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
      INSERT INTO vocabulary VALUES ('風土記', '["不動機","ふどき","フドキ"]', '["ふどきい"]', 'x'), ('Navie', '[]', '["なびい"]', 'x'), ('壊れ', 'no', 'no', 'x');`);
    old.close();

    const store = new Store(file);
    expect(store.words()).toEqual([{ word: '風土記', reading: 'ふどき' }, { word: 'Navie' }, { word: '壊れ' }]);
    store.close();
    const again = new Store(file);
    expect(again.words()[0]).toEqual({ word: '風土記', reading: 'ふどき' });
    again.close();
  });
});
