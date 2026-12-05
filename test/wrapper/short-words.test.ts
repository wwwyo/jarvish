import { describe, expect, it } from 'vitest';

import { shortWords } from '../../wrapper/short-words.ts';

describe('short words', () => {
  it('tells fillers and lone kana from an okay and from words that mean something', () => {
    for (const text of ['って', 'えっと、あの', 'えーと。', 'Hmm...', 'か', '…'])
      expect(shortWords(text)).toBe('noise');
    for (const text of ['うん', 'はい。', 'OK', 'うんうん、了解']) expect(shortWords(text)).toBe('yes');
    for (const text of ['次', '止めて', 'うん、お願いして', 'PRを作って', 'ありがとう'])
      expect(shortWords(text)).toBeNull();
  });
});
