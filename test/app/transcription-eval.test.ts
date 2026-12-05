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
    expect(units('ＡＩに、「予定」を聞く。', 'ja')).toEqual(['a', 'i', 'に', '予', '定', 'を', '聞', 'く']);
    expect(units('Don’t   stop, Jarvis!', 'en')).toEqual(["don't", 'stop', 'jarvis']);
    expect(units("'quoted' words", 'en')).toEqual(['quoted', 'words']);
  });

  it('counts the fewest edits', () => {
    expect(editDistance([...'kitten'], [...'sitting'])).toBe(3);
    expect(editDistance([], ['a', 'b'])).toBe(2);
    expect(editDistance(['a'], ['a'])).toBe(0);
  });

  it("reads the words back from the recognizer's hint", () => {
    expect(wordsFromHint('風土記=ふどき,不動機\nJarvis\n=x\n')).toEqual([
      { word: '風土記', readings: ['ふどき', '不動機'] },
      { word: 'Jarvis', readings: [] },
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
