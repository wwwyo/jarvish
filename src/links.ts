const ADDRESS = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
const TRAILING = /[.,;:!?'")\]*_~]$/;
const KEPT = /\[([^[\]\n]*)\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g;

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

export function keptLink(words: string, address: string): string {
  const clean = words.replace(/[[\]\n]/g, '').trim();
  if (!isWebAddress(address)) return clean;
  if (clean === '' || clean === address) return address;
  return `[${clean}](${address})`;
}

export interface TextPiece {
  text: string;
  href?: string;
  from: number;
  to: number;
  at: number;
}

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

function bareAddresses(text: string, offset: number): TextPiece[] {
  const found: TextPiece[] = [];
  for (const match of text.matchAll(ADDRESS)) {
    let address = match[0];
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

export function shownText(pieces: TextPiece[]): string {
  return pieces.map((piece) => piece.text).join('');
}

export function linksSpelledOut(text: string): string {
  return text.replace(KEPT, (whole, words: string, address: string) =>
    isWebAddress(address) ? `${words} (${address})` : whole,
  );
}

export function withoutAddresses(text: string): string {
  return shownText(textPieces(text).filter((piece) => !(piece.href && piece.at === piece.from)));
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
