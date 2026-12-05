import { describe, expect, it } from 'vitest';

import { byModel, nextToRead, percent } from '../../app/SettingsEval.tsx';
import {
  editDistance,
  type EvalRun,
  type EvalSet,
  scoreRun,
  units,
  wordsFromHint,
} from '../../src/transcription-eval.ts';

describe('scoring a transcription', () => {
  it('compares Japanese by characters and other languages by words, written the same way', () => {
    expect(units('ＡＩに、「予定」を聞く。', 'ja')).toEqual(['a', 'i', 'ニ', '予', '定', 'ヲ', '聞', 'ク']);
    expect(units('Don’t   stop, Jarvis!', 'en')).toEqual(['do', 'not', 'stop', 'jarvis']);
    expect(units("Jarvis's notes", 'en')).toEqual(["jarvis's", 'notes']);
    expect(units("'quoted' words", 'en')).toEqual(['quoted', 'words']);
  });

  it('does not count writing the same thing another way as an error', () => {
    const same = (a: string, b: string, language: string) => expect(units(a, language)).toEqual(units(b, language));
    same('九時に起こして', '9時に起こして', 'ja');
    same('三十五人', '35人', 'ja');
    same('二〇二六年', '2026年', 'ja');
    same('一万二千円', '12,000円', 'ja');
    same('1万2千円', '12000円', 'ja');
    same('ふどきの予算', 'フドキの予算', 'ja');
    same('見せて下さい', '見せてください', 'ja');
    same('3ヶ月', '三か月', 'ja');
    same('50%', '五十パーセント', 'ja');
    same("I don't have nine", 'I do not have 9', 'en');
    same('twenty-five percent', '25%', 'en');
    same('a hundred and five', '105', 'en');
    same('two thousand three hundred', '2,300', 'en');
    same("Okay, I'm in", 'ok i am in', 'en');
    same('cannot', "can't", 'en');
    // What was said differently still counts.
    expect(units('five twenty', 'en')).toEqual(['5', '20']);
    expect(units('two and three', 'en')).toEqual(['2', 'and', '3']);
    expect(units('九時', 'ja')).not.toEqual(units('十時', 'ja'));
  });

  it('counts the fewest edits', () => {
    expect(editDistance([...'kitten'], [...'sitting'])).toBe(3);
    expect(editDistance([], ['a', 'b'])).toBe(2);
    expect(editDistance(['a'], ['a'])).toBe(0);
  });

  it("reads the words back from the recognizer's hint", () => {
    expect(wordsFromHint('風土記=ふどき,不動機\nJarvis\n=x\n')).toEqual([
      { word: '風土記', readings: [], mistakes: ['ふどき', '不動機'] },
      { word: 'Jarvis', readings: [], mistakes: [] },
    ]);
  });

  it("scores a run over every sentence's length, correcting with the vocabulary only where it was given", () => {
    const set: EvalSet = {
      id: 's',
      language: 'en',
      source: 'claude-code',
      createdAt: 'x',
      sentences: ['show me the budget', 'what about tomorrow'],
    };
    const run: EvalRun = {
      id: 'r',
      at: 'x',
      hint: 'budget=budge it',
      results: [
        {
          model: 'm',
          name: 'M',
          vocabulary: false,
          items: [
            { index: 0, text: 'show me the budge it', ms: 10 },
            { index: 1, text: 'what about tomorrow', ms: 30 },
            { index: 9, text: 'not in the set', ms: 1 },
          ],
        },
        { model: 'm', name: 'M', vocabulary: true, items: [{ index: 0, text: 'show me the budge it', ms: 20 }] },
      ],
    };
    const [best, worst] = scoreRun(set, run);
    expect(best).toMatchObject({ vocabulary: true, rate: 0, ms: 20 });
    // budget → budge it: one substitution and one insertion over seven words.
    expect(worst).toMatchObject({ vocabulary: false, ms: 20 });
    expect(worst?.rate).toBeCloseTo(2 / 7);
    expect(worst?.items.map((item) => item.edits)).toEqual([2, 0]);
  });

  it('scores a sentence heard in other characters as heard right', () => {
    const set: EvalSet = { id: 's', language: 'ja', source: 'jarvis', createdAt: 'x', sentences: ['九時に起こして'] };
    const run: EvalRun = {
      id: 'r',
      at: 'x',
      hint: '',
      results: [{ model: 'm', name: 'M', vocabulary: false, items: [{ index: 0, text: '9時に起こして。', ms: 1 }] }],
    };
    expect(scoreRun(set, run)[0]).toMatchObject({ rate: 0 });
  });
});

describe('the settings window’s test', () => {
  it('reads on from the next sentence not yet recorded', () => {
    expect(nextToRead(4, [0, 2], 0)).toBe(1);
    expect(nextToRead(4, [0, 2], 2)).toBe(3);
    expect(nextToRead(4, [0, 1, 2, 3], 0)).toBeNull();
  });

  it('shows a row per model, without the vocabulary and with it', () => {
    const result = (vocabulary: boolean, rate: number | null) => ({
      model: 'm',
      name: 'M',
      vocabulary,
      rate,
      ms: 1,
      items: [],
      failed: 0,
    });
    const rows = byModel([result(true, 0.05), result(false, 0.1)]);
    expect(rows).toHaveLength(1);
    expect([rows[0]?.without?.rate, rows[0]?.with?.rate]).toEqual([0.1, 0.05]);
    expect([percent(0.1234), percent(null)]).toEqual(['12.3%', '–']);
  });
});
