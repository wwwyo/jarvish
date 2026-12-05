import type { NoticeKind } from '../wrapper/events.ts';
// The conversation by voice, kept apart from the audio (voice.ts) so it runs in tests. A finished turn the
// listener heard gets the vocabulary's spellings and goes to the wrapper like typed words (asking to start over
// too: Jarvis clears the conversation once its reply ends).
// What Jarvis writes in the turns started by voice is read aloud a sentence at a time, and so is a question it
// asks in them. When the owner cuts in, Jarvis's voice stops and its answer is aborted, unless it is waiting on a
// question: an abort would answer it no, and the owner's words answer it instead.
// A turn ends at a pause, and the owner may only have been pausing: when they talk again soon after their words
// were sent, before Jarvis has said anything, the turn sent is dropped (its answer stops and is not read) and its
// words go again joined with the new ones, so Jarvis answers what they meant as one.
import { corrected, readAloud, Sentences, type Word } from './voice-words.ts';
import type { SendResult, StoredEvent } from './wrapper.ts';

/** What the voice needs from the rest of the panel. */
export interface TalkParts {
  send(text: string): Promise<SendResult>;
  abort(): Promise<void>;
  /** Reads one sentence aloud, after those already waiting. */
  speak(text: string): void;
  /** Stops Jarvis's voice now and drops what was waiting. */
  hush(): void;
  /** The lines the voice says itself, in the owner's language. */
  lines: { unreachable: string; answerFailed: string; closedAlready: string };
  /** Now, in milliseconds (Date.now unless a test sets it). */
  now?: () => number;
}

/** How soon after a turn is sent the owner talking again carries it on, when Jarvis has said nothing since. */
export const CONTINUE_MS = 3000;

/** The words of a turn the voice sent, and when, until the owner's next talk shows whether it went on. */
interface Sent {
  text: string;
  at: number;
  /** Null until the wrapper names the turn. */
  turnId: string | null;
  /** Joined into a later turn: its answer is not read. */
  dropped: boolean;
}

/** Two pieces of talk as one: Japanese and Chinese run on, other languages take a space. */
export function joined(before: string, after: string): string {
  const a = before.trimEnd();
  const b = after.trimStart();
  if (!a || !b) return a + b;
  const close = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。！？]/u;
  return close.test(a.at(-1) ?? '') || close.test(b[0] ?? '') ? a + b : `${a} ${b}`;
}

/**
 * The notices Jarvis is told too, whose answer says them in its own words: shown on their card, not read aloud,
 * so nothing is said twice. (A stopped step is still read: Jarvis is not always told why.) When the turn fails, no
 * answer says them, so they are read after the failure.
 */
const TOLD_IN_THE_ANSWER: ReadonlySet<NoticeKind> = new Set(['permission']);

/** How many events of unknown turns are kept for a reply that comes late. */
const EARLY_KEPT = 200;

export class Talk {
  readonly #parts: TalkParts;
  /** The turns started (or answered) by voice, each with its sentences so far. */
  readonly #turns = new Map<string, Sentences>();
  /** The questions open now. */
  readonly #open = new Set<string>();
  /**
   * The questions already asked again aloud. Each is asked again once: the mic is always on, so whatever else it
   * hears while a question waits (the owner talking to someone, a noise, Jarvis's own voice) would otherwise have
   * Jarvis talking the whole time. The card keeps showing what was heard.
   */
  readonly #retried = new Set<string>();
  /** The turn each question belongs to, kept after it closes: its closing may arrive before the answer's reply. */
  readonly #askTurns = new Map<string, string | null>();
  /** Turns aborted by cutting in: their end is not read as a failure. */
  readonly #cut = new Set<string>();
  /** The notices left to the answer while turns run: read if a turn fails, forgotten once none runs. */
  readonly #untold: string[] = [];
  /**
   * The last events of turns not known yet: a turn's first words, or its failure, can arrive before the reply that
   * names it. Played again when a turn started by voice turns out to be one of them.
   */
  #early: StoredEvent[] = [];
  /** The turn the voice sent last. */
  #sent: Sent | null = null;
  /** The turn the owner's talk now carries on, found when they started. */
  #continuing: Sent | null = null;
  /** When Jarvis last said something. */
  #spokeAt = -Infinity;
  words: Word[] = [];

  constructor(parts: TalkParts) {
    this.#parts = parts;
  }

  /** The owner started talking: it carries on the turn just sent if it is soon and Jarvis has said nothing yet. */
  talking(): void {
    const sent = this.#sent;
    this.#continuing =
      sent && this.#now() - sent.at <= CONTINUE_MS && this.#spokeAt < sent.at && this.#open.size === 0 ? sent : null;
  }

  /** The words of a finished turn. */
  async heard(text: string): Promise<void> {
    const words = corrected(text, this.words);
    const from = this.#continuing;
    this.#continuing = null;
    let full = words;
    if (from && from === this.#sent && this.#open.size === 0) {
      // The turn sent was only a pause: it stops unread, and its words go again with these.
      from.dropped = true;
      full = joined(from.text, words);
      this.#parts.hush();
      if (from.turnId && this.#turns.has(from.turnId)) this.#cut.add(from.turnId);
    }
    const sent: Sent = { text: full, at: this.#now(), turnId: null, dropped: false };
    this.#sent = sent;
    let result: SendResult;
    try {
      result = await this.#parts.send(full);
    } catch (error) {
      console.warn('[jarvis] voice: could not send the words:', error);
      if (this.#sent === sent) this.#sent = null;
      this.#say(this.#parts.lines.unreachable);
      return;
    }
    if (!('turnId' in result) && this.#sent === sent) this.#sent = null;
    if ('turnId' in result) {
      sent.turnId = result.turnId;
      // Joined into later words before the wrapper named it: the wrapper stops it, and nothing of it is read.
      if (sent.dropped) return;
      this.#turns.set(result.turnId, new Sentences());
      const early = this.#early.filter((event) => 'turnId' in event && event.turnId === result.turnId);
      this.#early = this.#early.filter((event) => !early.includes(event));
      for (const event of early) this.event(event);
    } else if ('answered' in result) {
      // A question asked in a typed turn and answered by voice: the rest of that turn is read too.
      const turn = this.#askTurns.get(result.answered);
      if (turn && !this.#turns.has(turn)) this.#turns.set(turn, new Sentences());
    } else if ('retry' in result) {
      if (this.#retried.has(result.retry)) return;
      this.#retried.add(result.retry);
      this.#say(result.message);
    } else if ('closed' in result) {
      this.#say(this.#parts.lines.closedAlready);
    }
  }

  /** Each stored event of the conversation, in order (replayed ones too). */
  event(event: StoredEvent): void {
    if ((event.type === 'text-delta' || event.type === 'turn-end') && !this.#turns.has(event.turnId)) {
      this.#early.push(event);
      if (this.#early.length > EARLY_KEPT) this.#early.shift();
    }
    switch (event.type) {
      case 'text-delta': {
        const sentences = this.#cut.has(event.turnId) ? undefined : this.#turns.get(event.turnId);
        if (sentences) for (const sentence of sentences.push(event.text)) this.#say(sentence);
        return;
      }
      case 'ask': {
        this.#open.add(event.askId);
        this.#askTurns.set(event.askId, event.turnId);
        const sentences =
          event.turnId === null || this.#cut.has(event.turnId) ? undefined : this.#turns.get(event.turnId);
        if (!sentences) return;
        for (const sentence of sentences.flush()) this.#say(sentence);
        this.#say(event.spoken);
        return;
      }
      case 'ask-closed':
        this.#open.delete(event.askId);
        this.#retried.delete(event.askId);
        return;
      case 'notice':
        if (this.#turns.size === 0) return;
        if (!TOLD_IN_THE_ANSWER.has(event.kind)) this.#say(event.message);
        else if (!this.#untold.includes(event.message)) this.#untold.push(event.message);
        return;
      case 'turn-end': {
        const sentences = this.#turns.get(event.turnId);
        if (!sentences) return;
        this.#turns.delete(event.turnId);
        const untold = this.#turns.size === 0 ? this.#untold.splice(0) : [...this.#untold];
        const cut = this.#cut.delete(event.turnId);
        if (cut) return;
        for (const sentence of sentences.flush()) this.#say(sentence);
        if (event.reason !== 'failed') return;
        this.#say(this.#parts.lines.answerFailed);
        for (const message of untold) this.#say(message);
        return;
      }
      case 'cleared':
        // The talk before it is let go; the reply that said so is still read to its end.
        this.#early = [];
        this.#untold.length = 0;
        return;
      default:
        return;
    }
  }

  /** The owner cut Jarvis off: its voice stops, and so does its answer unless it waits on a question. */
  cutIn(): void {
    this.#parts.hush();
    if (this.#open.size > 0) return;
    const running = [...this.#turns.keys()].filter((turn) => !this.#cut.has(turn));
    if (running.length === 0) return;
    for (const turn of running) this.#cut.add(turn);
    this.#parts.abort().catch((error) => console.warn('[jarvis] voice: abort:', error));
  }

  #say(text: string): void {
    const line = readAloud(text, this.words).trim();
    if (!line) return;
    this.#spokeAt = this.#now();
    this.#parts.speak(line);
  }

  #now(): number {
    return this.#parts.now?.() ?? Date.now();
  }
}
