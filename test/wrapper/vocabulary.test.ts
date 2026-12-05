import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { Store } from '../../wrapper/store.ts';
import { keepWord, splitWays } from '../../wrapper/vocabulary.ts';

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
  it('keeps a word with its readings and mistakes apart, a way given as both kept as a reading', () => {
    const store = new Store(path());
    expect(
      keepWord(store, {
        word: 'Jarvis',
        readings: ['ジャービス', 'ジャービス'],
        mistakes: ['ジャービス', 'Jervis', 'Jarvis'],
      }),
    ).toBe('added');
    expect(store.words()).toEqual([{ word: 'Jarvis', readings: ['ジャービス'], mistakes: ['Jervis'] }]);
    expect(keepWord(store, { word: 'Jarvis', readings: ['ジャーヴィス'] })).toBe('fixed');
    expect(keepWord(store, { word: '風土記', mistakes: Array.from({ length: 21 }, (_, i) => `m${i}`) })).toBe(
      'bad-word',
    );
    expect(store.words()).toEqual([{ word: 'Jarvis', readings: ['ジャーヴィス'], mistakes: [] }]);
    store.close();
  });

  it('splits the one list a word kept before: kana ones are readings, the rest mistakes', () => {
    expect(splitWays(['ふどき', 'フドキ', '不動機', 'fudoki', 'ジャー・ビス'])).toEqual({
      readings: ['ふどき', 'フドキ', 'ジャー・ビス'],
      mistakes: ['不動機', 'fudoki'],
    });

    const file = path();
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE vocabulary (word TEXT PRIMARY KEY, readings TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
      INSERT INTO vocabulary VALUES ('風土記', '["ふどき","不動機"]', 'x'), ('Jarvis', '[]', 'x'), ('壊れ', 'no', 'x');`);
    old.close();

    const store = new Store(file);
    expect(store.words()).toEqual([
      { word: '風土記', readings: ['ふどき'], mistakes: ['不動機'] },
      { word: 'Jarvis', readings: [], mistakes: [] },
      { word: '壊れ', readings: [], mistakes: [] },
    ]);
    store.close();
    // Split once: opening it again leaves the words as they are.
    const again = new Store(file);
    again.setWord('風土記', ['ふどき'], ['ふどき帳']);
    again.close();
    const third = new Store(file);
    expect(third.words()[0]).toEqual({ word: '風土記', readings: ['ふどき'], mistakes: ['ふどき帳'] });
    third.close();
  });
});
