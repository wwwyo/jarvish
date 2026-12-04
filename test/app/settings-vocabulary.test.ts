import { describe, expect, it } from 'vitest';

import { readingsOf } from '../../app/SettingsVocabulary.tsx';

describe('the readings typed for a word', () => {
  it('are split at commas, Japanese ones too, each kept once, spaces inside one kept', () => {
    expect(readingsOf('ふどき、フドキ, 不動機,ふどき')).toEqual(['ふどき', 'フドキ', '不動機']);
    expect(readingsOf(' jar vis ，, ')).toEqual(['jar vis']);
    expect(readingsOf('')).toEqual([]);
  });
});
