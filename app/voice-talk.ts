import type { NoticeKind } from '../wrapper/events.ts';
// The conversation by voice, kept apart from the audio (voice.ts) so it runs in tests. A finished turn the
// listener heard gets the vocabulary's spellings and goes to the wrapper like typed words (asking to start over
// too: Jarvis clears the conversation once its reply ends).
// What Jarvis writes in the turns started by voice is read aloud a sentence at a time, and so is a question it
// asks in them. Words that need no answer (an okay, a thanks) may get only a reaction (conversation_react): nothing
// is read, and the notch shows it with a short tone instead. When the owner cuts in, only Jarvis's voice stops: the
// rest of that answer is not read, but the work goes on, and the owner's words go to it (the wrapper adds them to the
// turn in progress), so what it says after them, which answers them, is read again. To stop the work, they say so.
// A turn that silence alone ended (Smart Turn was not sure the owner had finished) may only have been a pause: when
// they talk again soon after its words were sent, before Jarvis has answered it in any way, the turn sent is dropped
// (it is stopped and its answer not read) and its words go again joined with the new ones, so Jarvis answers what they
// meant as one. A turn Smart Turn was sure of is never joined: what follows it is new (often the same words said
// again because the first were taken down wrong), and goes alone.
import type { PanelTiming } from '../wrapper/timings.ts';
import { corrected, readAloud, Sentences, type Word } from './voice-words.ts';
import type { SendResult, StoredEvent } from './wrapper.ts';

/** What the voice needs from the rest of the panel. */
export interface TalkParts {
  send(text: string): Promise<SendResult>;
  abort(): Promise<void>;
  /**
   * Reads one sentence aloud, after those already waiting. `started`, when given, is called as its first sound
   * plays, with how long it took to read it into sound. `shown` is the sentence as written, for the notch.
   */
  speak(text: string, started?: (readingMs: number) => void, shown?: string): void;
  /** Stops Jarvis's voice now and drops what was waiting. */
  hush(): void;
  /** Jarvis answered a voice turn with a reaction instead of words: the notch shows it with a short tone. */
  react?(emoji: string): void;
  /**
   * Whether the answer of a turn the voice sent is read aloud: 'on' once the turn is known, 'ended' when its turn
   * ends (what was written is still read to its end), 'off' when it will not be read after all (cut off, or joined
   * into later words). The open card shows such an answer only as far as it has been read.
   */
  reading?(turnId: string, now: 'on' | 'ended' | 'off'): void;
  /** The lines the voice says itself, in the owner's language. */
  lines: { unreachable: string; answerFailed: string; closedAlready: string };
  /** Gets Jarvis ready for words on their way, so its start does not hold up the answer. */
  warm?(): void;
  /** What was measured for a turn started by voice (the wrapper logs it in debug mode). */
  timing?(timing: PanelTiming): void;
  /** The clock the timings are read from, in milliseconds. */
  now?(): number;
}

/** How soon after a turn is sent the owner talking again may carry it on, when Jarvis has not answered it yet. */
export const CONTINUE_MS = 3000;

/** The words of a turn the voice sent, and when, until the owner's next talk shows whether it went on. */
interface Sent {
  text: string;
  at: number;
  /** Null until the wrapper names the turn. */
  turnId: string | null;
  /** Joined into a later turn: its answer is not read. */
  dropped: boolean;
  /** Smart Turn was sure the owner had finished: nothing said after it carries it on. */
  complete: boolean;
  /** Jarvis has begun answering it (words, a question): nothing said after it carries it on. */
  answered: boolean;
  /**
   * The words went to a turn already working instead of starting one: nothing said after them carries them on,
   * since stopping that turn would stop its work. What follows goes to it too.
   */
  added: boolean;
}

/** How a finished turn came, beside its words. */
export interface HeardTurn {
  /** How long the turn took to close after the owner's last sound (the end of the turn, then the transcription). */
  closedMs?: number;
  /** Smart Turn was sure the owner had finished. Unknown counts as not sure. */
  complete?: boolean;
}

/** Two pieces of talk as one: Japanese and Chinese run on, other languages take a space. */
export function joined(before: string, after: string): string {
  const a = before.trimEnd();
  const b = after.trimStart();
  if (!a || !b) return a + b;
  const close = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。！？]/u;
  return close.test(a.at(-1) ?? '') || close.test(b[0] ?? '') ? a + b : `${a} ${b}`;
}

/** A warm-up is asked for at most this often: the owner starts and stops talking many times in a turn. */
const WARM_EVERY_MS = 5_000;

/** What is measured of a turn started by voice, from the moment its words came (the turn closed). */
interface Clock {
  at: number;
  timing: PanelTiming;
  /** The first sentence has gone to the voice: later ones are not timed. */
  spoke: boolean;
  /** Sent to the wrapper already. */
  told: boolean;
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
  /** The turn each question belongs to, kept after it closes: its closing may arrive before the answer's reply. */
  readonly #askTurns = new Map<string, string | null>();
  /**
   * Turns the owner cut in on: the rest of what they say is not read, until words are given to them (heard) or, if
   * none are, until the next step.
   */
  readonly #cut = new Set<string>();
  /** The notices left to the answer while turns run: read if a turn fails, forgotten once none runs. */
  readonly #untold: string[] = [];
  /**
   * The last events of turns not known yet: a turn's first words, or its failure, can arrive before the reply that
   * names it. Played again when a turn started by voice turns out to be one of them.
   */
  #early: StoredEvent[] = [];
  /** The voice turns being timed, by turn. */
  readonly #clocks = new Map<string, Clock>();
  #warmedAt = Number.NEGATIVE_INFINITY;
  /** The turn the voice sent last. */
  #sent: Sent | null = null;
  /** The turn the owner's talk now carries on, found when they started. */
  #continuing: Sent | null = null;
  /** When Jarvis last said something. */
  #spokeAt = Number.NEGATIVE_INFINITY;
  words: Word[] = [];

  constructor(parts: TalkParts) {
    this.#parts = parts;
  }

  /**
   * Gets Jarvis ready now (the owner started talking): its start then runs while they talk, not after. Asked for
   * at most once every few seconds.
   */
  warm(): void {
    const now = this.#now();
    if (now - this.#warmedAt < WARM_EVERY_MS) return;
    this.#warmedAt = now;
    this.#parts.warm?.();
  }

  /** The owner started talking: it may carry on the turn just sent, if that one may go on. */
  talking(): void {
    const sent = this.#sent;
    this.#continuing = sent && this.#carriesOn(sent) && this.#now() - sent.at <= CONTINUE_MS ? sent : null;
  }

  /**
   * The words of a finished turn. `closedMs`, when known, is for the timings; `complete` says whether Smart Turn
   * was sure the turn was over.
   */
  async heard(text: string, turn: HeardTurn = {}): Promise<void> {
    const { closedMs, complete = false } = turn;
    const at = this.#now();
    const words = corrected(text, this.words);
    const from = this.#continuing;
    this.#continuing = null;
    let full = words;
    // Checked again now: Jarvis may have begun answering while the owner talked.
    if (from && from === this.#sent && this.#carriesOn(from)) {
      // The turn sent was only a pause: it stops unread, and its words go again with these.
      from.dropped = true;
      full = joined(from.text, words);
      this.#parts.hush();
      if (from.turnId && this.#turns.has(from.turnId)) this.#cut.add(from.turnId);
      if (from.turnId) this.#parts.reading?.(from.turnId, 'off');
      // Words that come while a turn works go to it, so the turn sent is stopped first: Jarvis hears them once.
      await this.#parts.abort().catch((error) => console.warn('[jarvis] voice: abort:', error));
    }
    const sent: Sent = { text: full, at, turnId: null, dropped: false, complete, answered: false, added: false };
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
    if ('turnId' in result && result.added) {
      // Given to the turn at work: what it says from here on answers them, and is read, even after a cut-in.
      sent.turnId = result.turnId;
      sent.added = true;
      if (sent.dropped) return;
      // Read from here on, but the card shows the turn's answer whole: part of it was written before the words.
      this.#turns.set(result.turnId, new Sentences());
      this.#cut.delete(result.turnId);
      const early = this.#early.filter(
        (event) => 'turnId' in event && event.turnId === result.turnId && event.seq > result.seq,
      );
      this.#early = this.#early.filter((event) => !('turnId' in event && event.turnId === result.turnId));
      for (const event of early) this.event(event);
    } else if ('turnId' in result) {
      sent.turnId = result.turnId;
      // Joined into later words before the wrapper named it: it was stopped, and nothing of it is read.
      if (sent.dropped) {
        this.#parts.reading?.(result.turnId, 'off');
        return;
      }
      this.#turns.set(result.turnId, new Sentences());
      this.#parts.reading?.(result.turnId, 'on');
      if (this.#parts.timing) {
        const timing: PanelTiming = { turnId: result.turnId, sent: this.#now() - at };
        if (closedMs !== undefined) timing.closed = closedMs;
        this.#clocks.set(result.turnId, { at, timing, spoke: false, told: false });
      }
      const early = this.#early.filter((event) => 'turnId' in event && event.turnId === result.turnId);
      this.#early = this.#early.filter((event) => !early.includes(event));
      for (const event of early) this.event(event);
    } else if ('answered' in result || 'carried' in result) {
      // A question asked in a typed turn and answered, or talked past, by voice: the rest of that turn is read too.
      const turn = this.#askTurns.get('answered' in result ? result.answered : result.carried);
      if (turn && !this.#turns.has(turn)) this.#turns.set(turn, new Sentences());
    } else if ('closed' in result) {
      this.#say(this.#parts.lines.closedAlready);
    }
  }

  /** Each stored event of the conversation, in order (replayed ones too). */
  event(event: StoredEvent): void {
    if (
      (event.type === 'text-delta' ||
        event.type === 'text-end' ||
        event.type === 'reaction' ||
        event.type === 'turn-end') &&
      !this.#turns.has(event.turnId)
    ) {
      this.#early.push(event);
      if (this.#early.length > EARLY_KEPT) this.#early.shift();
    }
    const last = this.#sent;
    // The wrapper answers the send only once Claude Code has taken the words, and their turn starts before that:
    // its start names the turn sent, so an answer that comes first is still seen as one.
    if (event.type === 'turn-start' && last && last.turnId === null && event.text === last.text) {
      last.turnId = event.turnId;
      if (!last.dropped) this.#parts.reading?.(event.turnId, 'on');
    }
    if (event.type === 'turn-add' && last && last.turnId === null && event.text === last.text) {
      last.turnId = event.turnId;
      last.added = true;
    }
    // Jarvis began answering the turn sent last: talk after it is new.
    if (
      (event.type === 'text-delta' || event.type === 'ask' || event.type === 'reaction') &&
      last?.turnId &&
      event.turnId === last.turnId
    ) {
      last.answered = true;
    }
    switch (event.type) {
      case 'text-delta': {
        const sentences = this.#cut.has(event.turnId) ? undefined : this.#turns.get(event.turnId);
        if (!sentences) return;
        const clock = this.#clocks.get(event.turnId);
        if (clock) clock.timing.firstWords ??= this.#now() - clock.at;
        for (const sentence of sentences.push(event.text)) this.#say(sentence, event.turnId);
        return;
      }
      case 'text-end': {
        // A step or a drawing comes next. After a cut-in that gave the work no words (a cough, a noise), what the
        // work says after that step is new, so it is read again; only the part the owner talked over is not.
        if (this.#cut.delete(event.turnId)) {
          if (this.#turns.has(event.turnId)) this.#turns.set(event.turnId, new Sentences());
          return;
        }
        // What is written so far is read now, not after it.
        const sentences = this.#turns.get(event.turnId);
        if (sentences) for (const sentence of sentences.flush()) this.#say(sentence, event.turnId);
        return;
      }
      case 'reaction': {
        // Its answer is the reaction: nothing to read, only the notch's nod and tone.
        if (this.#cut.has(event.turnId) || !this.#turns.has(event.turnId)) return;
        this.#parts.react?.(event.emoji);
        return;
      }
      case 'ask': {
        this.#open.add(event.askId);
        this.#askTurns.set(event.askId, event.turnId);
        const sentences =
          event.turnId === null || this.#cut.has(event.turnId) ? undefined : this.#turns.get(event.turnId);
        if (!sentences) return;
        for (const sentence of sentences.flush()) this.#say(sentence, event.turnId ?? undefined);
        this.#say(event.spoken, event.turnId ?? undefined);
        return;
      }
      case 'ask-closed':
        this.#open.delete(event.askId);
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
        const clock = this.#clocks.get(event.turnId);
        // A turn that never spoke is timed as far as it went.
        if (clock && (cut || !clock.spoke)) this.#tell(event.turnId, clock);
        if (cut) {
          this.#parts.reading?.(event.turnId, 'off');
          return;
        }
        for (const sentence of sentences.flush()) this.#say(sentence, event.turnId);
        // Told once its last words are on their way, so the voice counts as still reading them.
        this.#parts.reading?.(event.turnId, 'ended');
        if (event.reason !== 'failed') return;
        this.#say(this.#parts.lines.answerFailed);
        for (const message of untold) this.#say(message);
        return;
      }
      case 'cleared':
        // The talk before it is let go; the reply that said so is still read to its end. The fresh conversation is
        // made ready for the next words.
        this.#early = [];
        this.#untold.length = 0;
        this.#warmedAt = this.#now();
        this.#parts.warm?.();
        return;
      default:
        return;
    }
  }

  /**
   * The owner cut Jarvis off: its voice stops and the rest of what it was saying is not read, but its work goes on.
   * Their words go to that work, and what it says after them is read (heard); with no words, what it says after its
   * next step is read. While it waits on a question, their
   * words answer it, and the rest is read as before.
   */
  cutIn(): void {
    this.#parts.hush();
    if (this.#open.size > 0) return;
    for (const turn of this.#turns.keys()) {
      if (this.#cut.has(turn)) continue;
      this.#cut.add(turn);
      // What it says later is read again (heard, the next step), but the card shows its answer whole from here.
      this.#parts.reading?.(turn, 'off');
    }
  }

  /**
   * Whether talk after this sent turn may carry it on: silence alone ended it, Jarvis has neither answered it nor
   * said anything since, and no question waits.
   */
  #carriesOn(sent: Sent): boolean {
    return !sent.complete && !sent.answered && !sent.added && this.#spokeAt < sent.at && this.#open.size === 0;
  }

  #say(text: string, turnId?: string): void {
    const line = readAloud(text, this.words).trim();
    if (!line) return;
    const shown = text.trim();
    this.#spokeAt = this.#now();
    const clock = turnId === undefined ? undefined : this.#clocks.get(turnId);
    if (!clock || clock.spoke) {
      this.#parts.speak(line, undefined, shown);
      return;
    }
    clock.spoke = true;
    clock.timing.firstSentence = this.#now() - clock.at;
    this.#parts.speak(
      line,
      (reading) => {
        clock.timing.firstSound = this.#now() - clock.at;
        clock.timing.reading = reading;
        if (turnId !== undefined) this.#tell(turnId, clock);
      },
      shown,
    );
  }

  /** Sends a voice turn's timings once. */
  #tell(turnId: string, clock: Clock): void {
    this.#clocks.delete(turnId);
    if (clock.told) return;
    clock.told = true;
    this.#parts.timing?.(clock.timing);
  }

  #now(): number {
    return this.#parts.now?.() ?? performance.now();
  }
}
