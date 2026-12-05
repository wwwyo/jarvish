// Links in Jarvis's answers, shared by wrapper/ and app/. The wrapper makes an answer plain text (wrapper/plain-text.ts)
// but keeps each web link in one form, `[words](https://…)`, so the card can show its words as a link the owner can
// press. A bare address (https://… in the words) is a link too. The voice reads a link's words and never an address.

/** A web address in Jarvis's words: http or https, in the characters an address is written with. */
const ADDRESS = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
/** What an address does not end with: a stop or a closing mark written after it. */
const TRAILING = /[.,;:!?'")\]*_~]$/;
/** A link as the wrapper keeps it: its words (none of [ ] or a line break) and its web address. */
const KEPT = /\[([^[\]\n]*)\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g;

/**
 * Whether `address` is one a link may open: http or https, with a host and no sign-in before it (the host a link
 * shows is the one it opens), and nothing that is not an address.
 */
export function isWebAddress(address: string): boolean {
  if (!/^https?:\/\/[^\s/?#\\@]/i.test(address) || /[\s\\<>"`{}^|]/.test(address)) return false;
  try {
    const url = new URL(address);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname !== '' &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

/** A link as the wrapper keeps it in an answer, or its words alone when the address is not a web address. */
export function keptLink(words: string, address: string): string {
  const clean = words.replace(/[[\]\n]/g, '').trim();
  if (!isWebAddress(address)) return clean;
  if (clean === '' || clean === address) return address;
  return `[${clean}](${address})`;
}

/**
 * One piece of an answer's text: words, or a link (`href`). `from` and `to` are where it is in the text as written,
 * and `at` where its first shown character is: a kept link shows its words, which start after its `[`.
 */
export interface TextPiece {
  text: string;
  href?: string;
  from: number;
  to: number;
  at: number;
}

/** An answer's text in pieces: its words, its kept links and its bare addresses. */
export function textPieces(text: string): TextPiece[] {
  const links: TextPiece[] = [];
  for (const match of text.matchAll(KEPT)) {
    const from = match.index;
    const address = match[2] ?? '';
    if (!isWebAddress(address)) continue;
    links.push({ text: match[1] ?? '', href: address, from, to: from + match[0].length, at: from + 1 });
  }
  const pieces: TextPiece[] = [];
  let at = 0;
  const words = (from: number, to: number) => {
    if (to <= from) return;
    for (const bare of bareAddresses(text.slice(from, to), from)) {
      if (bare.from > from) pieces.push({ text: text.slice(from, bare.from), from, to: bare.from, at: from });
      pieces.push(bare);
      from = bare.to;
    }
    if (to > from) pieces.push({ text: text.slice(from, to), from, to, at: from });
  };
  for (const link of links) {
    words(at, link.from);
    pieces.push(link);
    at = link.to;
  }
  words(at, text.length);
  return pieces;
}

/** The bare web addresses in `text`, as pieces placed `offset` into the whole text. */
function bareAddresses(text: string, offset: number): TextPiece[] {
  const found: TextPiece[] = [];
  for (const match of text.matchAll(ADDRESS)) {
    let address = match[0];
    // A stop or a closing mark after an address is the sentence's, unless a ( in the address opened it.
    while (TRAILING.test(address)) {
      const last = address.at(-1);
      if (last === ')' && count(address, '(') >= count(address, ')')) break;
      address = address.slice(0, -1);
    }
    if (!isWebAddress(address)) continue;
    const from = offset + match.index;
    found.push({ text: address, href: address, from, to: from + address.length, at: from });
  }
  return found;
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * The pieces as far as they fall in `from`..`to` of the text as written, each cut to the characters it shows
 * there. A cut inside a link's marks or address cuts nothing of its words.
 */
export function piecesIn(pieces: TextPiece[], from: number, to: number): TextPiece[] {
  const out: TextPiece[] = [];
  for (const piece of pieces) {
    if (piece.to <= from || piece.from >= to) continue;
    const start = clamp(from - piece.at, 0, piece.text.length);
    const end = clamp(to - piece.at, 0, piece.text.length);
    if (end <= start) continue;
    out.push({
      ...piece,
      text: piece.text.slice(start, end),
      from: piece.at + start,
      to: piece.at + end,
      at: piece.at + start,
    });
  }
  return out;
}

/** Where in the text as written the `shown`-th character shown from `from` on ends: for words shown one by one. */
export function writtenAfter(pieces: TextPiece[], from: number, shown: number): number {
  let left = shown;
  let end = from;
  for (const piece of piecesIn(pieces, from, Number.POSITIVE_INFINITY)) {
    if (left <= 0) break;
    const take = Math.min(left, piece.text.length);
    end = piece.at + take;
    left -= take;
  }
  return end;
}

/** The text as it is shown: a kept link by its words. */
export function shownText(pieces: TextPiece[]): string {
  return pieces.map((piece) => piece.text).join('');
}

/** The text with each kept link as its words and its address after it, `words (https://…)`: plain words for a log. */
export function linksSpelledOut(text: string): string {
  return text.replace(KEPT, (whole, words: string, address: string) =>
    isWebAddress(address) ? `${words} (${address})` : whole,
  );
}

/** The text with each kept link as its words and every web address left out: what the voice reads. */
export function withoutAddresses(text: string): string {
  return shownText(textPieces(text).filter((piece) => !(piece.href && piece.at === piece.from)));
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
