import { describe, expect, it } from 'vitest';

import {
  isWebAddress,
  keptLink,
  linksSpelledOut,
  piecesIn,
  shownText,
  textPieces,
  withoutAddresses,
  writtenAfter,
} from '../src/links.ts';

describe('links in an answer', () => {
  it('takes only web addresses, with a host', () => {
    expect(isWebAddress('https://example.com/a_(b)')).toBe(true);
    expect(isWebAddress('http://127.0.0.1:3000/')).toBe(true);
    expect(isWebAddress('javascript:alert(1)')).toBe(false);
    expect(isWebAddress('file:///etc/passwd')).toBe(false);
    expect(isWebAddress('https:///a')).toBe(false);
    expect(isWebAddress('https://user@example.com/')).toBe(false);
    expect(isWebAddress('docs/a.md')).toBe(false);
  });

  it('keeps a web link in one form, and the words alone otherwise', () => {
    expect(keptLink('ドキュメント', 'https://example.com/docs')).toBe('[ドキュメント](https://example.com/docs)');
    expect(keptLink('a [b]', 'https://example.com/')).toBe('[a b](https://example.com/)');
    expect(keptLink('', 'https://example.com/')).toBe('https://example.com/');
    expect(keptLink('docs', 'docs/a.md')).toBe('docs');
  });

  it('finds kept links and bare addresses, and where each is written', () => {
    const text = '詳しくは[ドキュメント](https://example.com/docs)、または https://example.com/a?b=1。';
    const pieces = textPieces(text);
    expect(pieces.map((piece) => [piece.text, piece.href ?? null])).toEqual([
      ['詳しくは', null],
      ['ドキュメント', 'https://example.com/docs'],
      ['、または ', null],
      ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
      ['。', null],
    ]);
    expect(shownText(pieces)).toBe('詳しくはドキュメント、または https://example.com/a?b=1。');
    expect(text.slice(pieces[1]?.at, (pieces[1]?.at ?? 0) + 6)).toBe('ドキュメント');
  });

  it('leaves the stop and the bracket after a bare address out of it', () => {
    const hrefs = (text: string) => textPieces(text).flatMap((piece) => (piece.href ? [piece.href] : []));
    expect(hrefs('See https://example.com/a. Then (https://example.com/b), https://x.org/w_(c)!')).toEqual([
      'https://example.com/a',
      'https://example.com/b',
      'https://x.org/w_(c)',
    ]);
    expect(hrefs('https://example.comを開いて')).toEqual(['https://example.com']);
  });

  it('cuts the pieces to a part of the text as written, never into a link’s marks', () => {
    const text = 'Read [the docs](https://example.com/d) now.';
    const pieces = textPieces(text);
    const part = (from: number, to: number) =>
      piecesIn(pieces, from, to).map((piece) => (piece.href ? `<${piece.text}>` : piece.text));
    expect(part(0, text.length)).toEqual(['Read ', '<the docs>', ' now.']);
    expect(part(0, 6)).toEqual(['Read ']);
    expect(part(0, 7)).toEqual(['Read ', '<t>']);
    expect(part(0, text.indexOf(']') + 3)).toEqual(['Read ', '<the docs>']);
    expect(part(text.indexOf(')') + 1, text.length)).toEqual([' now.']);
    expect(writtenAfter(pieces, 0, 'Read the'.length)).toBe(text.indexOf(' docs'));
  });

  it('reads a link by its words and never an address', () => {
    expect(withoutAddresses('Read [the docs](https://example.com/d) or https://example.com/e now.')).toBe(
      'Read the docs or  now.',
    );
  });

  it('spells a link out as words and address for the log', () => {
    expect(linksSpelledOut('[ドキュメント](https://example.com/docs) を見て https://x.org')).toBe(
      'ドキュメント (https://example.com/docs) を見て https://x.org',
    );
  });
});
