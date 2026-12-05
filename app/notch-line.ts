// The one line of the conversation the closed notch shows between its signal and the microphone (App.tsx): what is
// being said now, the owner's words as they are heard or what Jarvis is reading aloud, so the owner can follow the
// talk without opening the card. Kept apart from the page so it runs in tests.
// What is being said now stands out from the rest: in the closed notch the line Jarvis is reading aloud (or the
// owner's words as they talk) is the active one, and a line shown only because Jarvis is still writing, or kept a
// moment after the talk went quiet, is the quiet one; in the open card the sentence being read is found in its
// answer (spokenIn) so it can stand out from the rest of the conversation.
// Like a video's captions, the part being read sits in the middle: a sentence too long for the line slides along
// as it is read (captionShift), so the words being said stay at the centre, never its end alone.

import { shownText, textPieces } from '../src/links.ts';
import type { Item, OrbState } from './conversation.ts';

/** Whose words the line holds: the owner's sit on a round fill, as in the card. */
export interface NotchLine {
  who: 'owner' | 'jarvis';
  text: string;
  /** Being said now: the owner's words as they talk, or what Jarvis is reading aloud. */
  active: boolean;
  /** How far through the line Jarvis's voice is, while it reads it. */
  pace?: Pace;
  /** The owner's words got a reaction instead of an answer in words (conversation_react): shown after them. */
  reaction?: string;
}

/**
 * Which part of the sentence the piece playing reads, as fractions of the sentence's length, how long it plays
 * (ms) and when it started (performance.now()).
 */
export interface Pace {
  from: number;
  to: number;
  ms: number;
  at: number;
}

export interface NotchLineInputs {
  /** The owner's words so far while they talk (use-voice.ts, hearing). */
  hearing: string | null;
  /** What Jarvis is reading aloud now (use-voice.ts, saying). */
  saying: string | null;
  /** How far through it the voice is (use-voice.ts, pace). */
  pace?: Pace | null;
  /** What Jarvis is doing (conversation.ts, orbState). */
  orb: OrbState;
  /** The conversation the panel shows, oldest first (conversation.ts, recentExchanges). */
  items: Item[];
  /**
   * Jarvis just answered with a reaction (use-voice.ts, reacted): the owner's words show with it even once the turn
   * is over, as its answer.
   */
  reacted?: boolean;
}

/** How long the line stays once nothing is being said, before the notch is only its signal again. */
export const LINE_HOLD_MS = 6_000;

/**
 * The line to show now, or null while nothing is being said. The owner's words while they talk come first, then
 * what Jarvis reads aloud; while Jarvis works on a turn without reading, its newest sentence as it comes in, or
 * before its first words the owner's that it answers, with the reaction Jarvis answered them with, if any.
 */
export function notchLine(inputs: NotchLineInputs): NotchLine | null {
  const heard = oneLine(inputs.hearing ?? '');
  if (heard) return { who: 'owner', text: heard, active: true };
  const said = oneLine(inputs.saying ?? '');
  if (said)
    return inputs.pace
      ? { who: 'jarvis', text: said, active: true, pace: inputs.pace }
      : { who: 'jarvis', text: said, active: true };
  if (inputs.orb === 'offline') return null;
  if (inputs.orb === 'idle' && !inputs.reacted) return null;
  for (let index = inputs.items.length - 1; index >= 0; index--) {
    const item = inputs.items[index];
    if (item?.kind === 'user') {
      const text = oneLine(item.text);
      if (text)
        return item.reaction
          ? { who: 'owner', text, active: false, reaction: item.reaction }
          : { who: 'owner', text, active: false };
    } else if (item?.kind === 'assistant') {
      const text = lastSentence(item.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'));
      if (text) return { who: 'jarvis', text, active: false };
    }
  }
  return null;
}

/** Text on one line: a link by its words, Markdown's marks dropped and every run of spaces or line breaks made one space. */
export function oneLine(text: string): string {
  return shownText(textPieces(text))
    .replace(/```[^`]*```/g, ' ')
    .replace(/`+|\*+|~~/g, '')
    .replace(/^\s*(?:#{1,6}|[-+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The last sentence of a text, on one line: what Jarvis wrote last, as it streams in. */
export function lastSentence(text: string): string {
  const sentences = text
    .split(/\n+|(?<=[。．！？!?])|(?<=\.)\s/)
    .map(oneLine)
    .filter((sentence) => sentence !== '');
  return sentences.at(-1) ?? '';
}

/** Where the sentence being read aloud sits in the card: in which answer, and from where to where in its text. */
export interface Spoken {
  id: string;
  start: number;
  end: number;
}

/** An answer's text as the card shows it (App.tsx, ExchangeItem). */
export function answerText(item: Item & { kind: 'assistant' }): string {
  return item.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n\n')
    .trim();
}

/**
 * The sentence Jarvis reads aloud now, found in the answers the card shows, newest first. Within the answer read
 * last, it is looked for from where the last one was found, so a sentence said again later in the answer is found
 * in its own place. The same sentence twice in a row stays on the first: the pieces of one sentence come as the
 * same words, so they cannot be told from a repeat.
 */
export function spokenIn(items: Item[], saying: string | null, last: Spoken | null): Spoken | null {
  if (!saying) return null;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item?.kind !== 'assistant') continue;
    const range = spokenRange(answerText(item), saying, last?.id === item.id ? last.start : 0);
    if (range) return { id: item.id, ...range };
  }
  return null;
}

/** A link's target: written, never read aloud (voice-words.ts, plain). */
const LINK_TARGET = /\]\((?:[^()\s]|\([^()\s]*\))*\)/g;
/** A kept link's target at the end of its words, `](https://…)`, taken in with the sentence that ends on them. */
const LINK_TAIL = /^\]\((?:[^()\s]|\([^()\s]*\))*\)/;
/** What a sentence is matched by: its letters and digits, so Markdown's marks and spacing do not matter. */
const LETTER = /[\p{L}\p{N}]/u;
/** What the sentence's span takes in after its last letter: its stop, a closing bracket or quote, a mark. */
const CLOSERS = /[。．！？!?.…」』）)\]”’"'*_~`]/u;

/**
 * Where `sentence` (as read aloud: Markdown's marks dropped) sits in `text` (as written), from its first letter to
 * its stop, at or after `from` if it is there, else its first place; null when it is not in the text.
 */
export function spokenRange(text: string, sentence: string, from = 0): { start: number; end: number } | null {
  const wanted = letters(sentence);
  if (wanted.key === '') return null;
  const written = letters(unread(text));
  const after = written.starts.findIndex((at) => at >= from);
  let found = after >= 0 ? written.key.indexOf(wanted.key, after) : -1;
  if (found < 0) found = written.key.indexOf(wanted.key);
  if (found < 0) return null;
  const start = written.starts[found] ?? 0;
  let end = written.ends[found + wanted.key.length - 1] ?? start;
  for (;;) {
    const tail = LINK_TAIL.exec(text.slice(end));
    if (tail) end += tail[0].length;
    else if (end < text.length && CLOSERS.test(text[end] ?? '')) end++;
    else break;
  }
  return { start, end };
}

/** The text with what is never read aloud (a link's target, a bare address) blanked, each place kept where it is. */
function unread(text: string): string {
  let blanked = text.replace(LINK_TARGET, (target) => ' '.repeat(target.length));
  for (const piece of textPieces(text)) {
    if (!piece.href || piece.at !== piece.from) continue;
    blanked = blanked.slice(0, piece.from) + ' '.repeat(piece.to - piece.from) + blanked.slice(piece.to);
  }
  return blanked;
}

/** The letters and digits of a text, each with where it starts and ends in it. */
function letters(text: string): { key: string; starts: number[]; ends: number[] } {
  let key = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index) ?? 0);
    if (LETTER.test(char)) {
      key += char;
      // One entry per code unit, so places in the key are places in these lists.
      for (let unit = 0; unit < char.length; unit++) {
        starts.push(index);
        ends.push(index + char.length);
      }
    }
    index += char.length;
  }
  return { key, starts, ends };
}

/** How wide the line fades out at an end with more beyond it (styles.css, .notch-line[data-caption]). */
export const CAPTION_FADE = 24;

/**
 * How far a line `textWidth` wide is moved (pixels, negative to the left) in a box `boxWidth` wide so the point
 * `at` of the way through it sits at the box's centre. Held so its first and last words never sink into the fade
 * at either end, nor leave more than the fade's width empty.
 */
export function captionShift(boxWidth: number, textWidth: number, at: number, fade = CAPTION_FADE): number {
  if (textWidth <= boxWidth) return 0;
  const centred = boxWidth / 2 - textWidth * Math.min(1, Math.max(0, at));
  return Math.min(fade, Math.max(boxWidth - textWidth - fade, centred));
}

/** The line's shift from `from` to `to` of the way through it, in even steps, for an animation as it is read. */
export function captionFrames(boxWidth: number, textWidth: number, from: number, to: number, steps = 24): number[] {
  return Array.from({ length: steps + 1 }, (_, step) =>
    captionShift(boxWidth, textWidth, from + ((to - from) * step) / steps),
  );
}

// While Jarvis reads an answer aloud, the open card shows it only as far as the voice has come, like the closed
// line: the sentences read already, then the one being read, word by word as it is said, and nothing written ahead
// of the voice. An answer whose turn the voice does not read (a typed turn), or one it has finished or stopped
// reading, shows whole as it comes.

/**
 * The turns whose answers are being read aloud, from what the voice says of each (whether its turn has ended):
 * a turn that has ended counts only while the voice still speaks. With the voice quiet, the ended ones are let go.
 */
export function turnsReading(turns: Map<string, boolean>, speaking: boolean): string[] {
  if (!speaking) for (const [turn, ended] of turns) if (ended) turns.delete(turn);
  return [...turns.keys()];
}

/**
 * How many characters of each answer the card shows, for the answers being read aloud: those before the sentence
 * read now (`spoken`), or, between sentences, as far as the voice has come (`reached`, by answer). Within a turn,
 * an answer before the one being read shows whole, and one after it nothing yet. Answers not listed show whole.
 */
export function readSoFar(
  items: Item[],
  reading: readonly string[],
  reached: ReadonlyMap<string, number>,
  spoken: Spoken | null,
): Map<string, number> {
  const shown = new Map<string, number>();
  for (const turn of reading) {
    const answers = items.filter(
      (item): item is Item & { kind: 'assistant' } => item.kind === 'assistant' && item.turnId === turn,
    );
    const at = answers.findLastIndex((item) => item.id === spoken?.id || reached.has(item.id));
    answers.forEach((item, index) => {
      if (index < at) return;
      if (index > at) shown.set(item.id, 0);
      else if (spoken?.id === item.id) shown.set(item.id, spoken.start);
      else shown.set(item.id, reached.get(item.id) ?? 0);
    });
  }
  return shown;
}

/** A letter that runs on in a word: a word of a spaced language is shown whole, never cut in the middle. */
const IN_WORD = /^[\p{L}\p{N}'’-]$/u;
/** Scripts written without spaces, shown a character at a time. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * How many characters of `sentence` the voice has said at `now` (performance.now()), from the part the piece
 * playing reads and how far it has played: all of it when its pace is unknown. A word of a spaced language shows
 * once it is begun, whole.
 */
export function unfolded(sentence: string, pace: Pace | null | undefined, now: number): number {
  if (!pace) return sentence.length;
  const played = pace.ms > 0 ? Math.min(1, Math.max(0, (now - pace.at) / pace.ms)) : 1;
  const part = Math.min(1, Math.max(0, pace.from + (pace.to - pace.from) * played));
  let count = Math.ceil(sentence.length * part);
  const runsOn = (char: string | undefined) => char !== undefined && IN_WORD.test(char) && !UNSPACED.test(char);
  if (count > 0) while (count < sentence.length && runsOn(sentence[count - 1]) && runsOn(sentence[count])) count++;
  return count;
}
