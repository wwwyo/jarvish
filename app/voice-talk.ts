import type { NoticeKind } from '../wrapper/events.ts';
// The conversation by voice, kept apart from the audio (voice.ts) so it runs in tests. A finished turn the
// listener heard passes the command dictionary, gets the vocabulary's spellings, and goes to the wrapper like typed words.
// What Jarvis writes in the turns started by voice is read aloud a sentence at a time, and so is a question it
// asks in them. When the owner cuts in, Jarvis's voice stops and its answer is aborted, unless it is waiting on a
// question: an abort would answer it no, and the owner's words answer it instead.
import { type Command, CommandGate, corrected, readAloud, Sentences, type Word } from './voice-words.ts';
import type { SendResult, StoredEvent } from './wrapper.ts';

/** What the voice needs from the rest of the panel. */
export interface TalkParts {
  send(text: string): Promise<SendResult>;
  abort(): Promise<void>;
  /** Starts the conversation over (the clear command). */
  clear(): Promise<void>;
  /** Reads one sentence aloud, after those already waiting. */
  speak(text: string): void;
  /** Stops Jarvis's voice now and drops what was waiting. */
  hush(): void;
  /** The lines the voice says itself, in the owner's language. */
  lines: { unreachable: string; answerFailed: string; closedAlready: string };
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
  readonly #commands = new CommandGate();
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
  /** Counts the clears, so words sent before one are not read out after it. */
  #cleared = 0;
  words: Word[] = [];

  /** The command dictionary, as the wrapper keeps it now. */
  set commands(commands: readonly Command[]) {
    this.#commands.use(commands);
  }

  constructor(parts: TalkParts) {
    this.#parts = parts;
  }

  /** The words of a finished turn. */
  async heard(text: string): Promise<void> {
    // "Stop" ends what Jarvis is saying and doing, and nothing more: it keeps listening, and says nothing back.
    const command = this.#commands.hear(text);
    if (command === 'stop') {
      this.cutIn();
      return;
    }
    // "Clear the conversation" starts it over, as clearing it does: Jarvis stops, and says nothing back.
    if (command === 'clear') {
      this.#parts.hush();
      this.#cleared += 1;
      this.#early = [];
      this.#turns.clear();
      this.#open.clear();
      this.#untold.length = 0;
      this.#parts.clear().catch((error) => console.warn('[jarvis] voice: clear:', error));
      return;
    }
    // A clear while the words are on their way: what they started is not read out.
    const cleared = this.#cleared;
    let result: SendResult;
    try {
      result = await this.#parts.send(corrected(text, this.words));
    } catch (error) {
      if (cleared !== this.#cleared) return;
      console.warn('[jarvis] voice: could not send the words:', error);
      this.#say(this.#parts.lines.unreachable);
      return;
    }
    if (cleared !== this.#cleared) return;
    if ('turnId' in result) {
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
    if (line) this.#parts.speak(line);
  }
}
