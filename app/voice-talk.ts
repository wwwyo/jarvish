import { type Looking, LOOKING_AT_NOTHING } from '../src/edge-card.ts';
import { pathsByName } from '../src/paths.ts';
import type { NoticeKind } from '../wrapper/events.ts';
import type { PanelTiming } from '../wrapper/timings.ts';
import { isLive } from './space-window.ts';
import { corrected, readAloud, Sentences, type Word } from './voice-words.ts';
import type { SendResult, StoredEvent } from './wrapper.ts';

export interface TalkParts {
  send(text: string, looking: Looking): Promise<SendResult>;
  look?(): Promise<Looking>;
  abort(): Promise<void>;
  speak(text: string, started?: (readingMs: number) => void, shown?: string): void;
  hush(): void;
  speaks?(): boolean;
  pause?(): void;
  resume?(): void;
  holds?(): boolean;
  react?(emoji: string): void;
  reading?(turnId: string, now: 'on' | 'ended' | 'off'): void;
  lines: { unreachable: string; answerFailed: string; closedAlready: string };
  warm?(): void;
  timing?(timing: PanelTiming): void;
  now?(): number;
}

interface Sent {
  text: string;
  looking: Promise<Looking>;
  at: number;
  turnId: string | null;
  dropped: boolean;
  complete: boolean;
  begun: boolean;
  spoken: boolean;
  acted: boolean;
  added: boolean;
}

export interface HeardTurn {
  closedMs?: number;
  complete?: boolean;
  looking?: Promise<Looking> | null;
}

export function joined(before: string, after: string): string {
  const a = before.trimEnd();
  const b = after.trimStart();
  if (!a || !b) return a + b;
  const close = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。！？]/u;
  return close.test(a.at(-1) ?? '') || close.test(b[0] ?? '') ? a + b : `${a} ${b}`;
}

const WARM_EVERY_MS = 5_000;

interface Clock {
  at: number;
  timing: PanelTiming;
  spoke: boolean;
  told: boolean;
}

const TOLD_IN_THE_ANSWER: ReadonlySet<NoticeKind> = new Set(['permission']);

const SHOWN_ONLY: ReadonlySet<NoticeKind> = new Set(['blocked']);

const EARLY_KEPT = 200;

export class Talk {
  readonly #parts: TalkParts;
  readonly #turns = new Map<string, Sentences>();
  readonly #open = new Set<string>();
  readonly #actionTurns = new Map<string, string | null>();
  readonly #cut = new Set<string>();
  readonly #untold: string[] = [];
  #early: StoredEvent[] = [];
  readonly #clocks = new Map<string, Clock>();
  #warmedAt = Number.NEGATIVE_INFINITY;
  #sent: Sent | null = null;
  readonly #voiced: Sent[] = [];
  #continuing: Sent | null = null;
  #hearing = false;
  #ownerTurn = false;
  #looking: Promise<Looking> | null = null;
  #held: { text: string; turnId: string | undefined }[] = [];
  readonly #openedAt: number;
  words: Word[] = [];

  constructor(parts: TalkParts) {
    this.#parts = parts;
    this.#openedAt = Date.now();
  }

  warm(): void {
    const now = this.#now();
    if (now - this.#warmedAt < WARM_EVERY_MS) return;
    this.#warmedAt = now;
    this.#parts.warm?.();
  }

  talking(): void {
    this.#looking ??= this.#look();
    this.#ownerTurn = true;
    this.#parts.pause?.();
    this.#hearing = true;
    const sent = this.#sent;
    this.#continuing = sent && this.#carriesOn(sent) ? sent : null;
  }

  quiet(): void {
    this.#hearing = false;
  }

  settled(): void {
    if (!this.#ownerTurn) return;
    this.#ownerTurn = false;
    this.#parts.resume?.();
    for (const { text, turnId } of this.#held.splice(0)) this.#say(text, turnId);
  }

  took(): Promise<Looking> | null {
    const looking = this.#looking;
    this.#looking = null;
    return looking;
  }

  async heard(text: string, turn: HeardTurn = {}): Promise<void> {
    this.#hearing = false;
    if (this.#ownerTurn) {
      this.#ownerTurn = false;
      if (this.#held.length > 0 || this.#parts.holds?.()) this.cutIn();
      this.#parts.resume?.();
    }
    const { closedMs, complete = false } = turn;
    const at = this.#now();
    const words = corrected(text, this.words);
    const from = this.#continuing;
    this.#continuing = null;
    let looking = turn.looking ?? this.#look();
    let full = words;
    if (from && from === this.#sent && this.#carriesOn(from)) {
      looking = from.looking;
      from.dropped = true;
      full = from.complete || from.begun ? `${from.text.trimEnd()}\n${words.trimStart()}` : joined(from.text, words);
      this.#parts.hush();
      if (from.turnId && this.#turns.has(from.turnId)) this.#cut.add(from.turnId);
      if (from.turnId) this.#parts.reading?.(from.turnId, 'off');
      await this.#parts.abort().catch((error) => console.warn('[jarvis] voice: abort:', error));
    }
    const sent: Sent = {
      text: full,
      looking,
      at,
      turnId: null,
      dropped: false,
      complete,
      begun: false,
      spoken: false,
      acted: false,
      added: false,
    };
    this.#sent = sent;
    this.#voiced.push(sent);
    let result: SendResult;
    try {
      result = await this.#parts.send(full, await looking);
    } catch (error) {
      console.warn('[jarvis] voice: could not send the words:', error);
      if (!sent.dropped) this.#forget(sent);
      if (this.#sent === sent) this.#sent = null;
      this.#say(this.#parts.lines.unreachable);
      return;
    }
    if (!('turnId' in result)) {
      this.#forget(sent);
      if (this.#sent === sent) this.#sent = null;
    }
    if ('turnId' in result && result.added) {
      sent.turnId = result.turnId;
      sent.added = true;
      if (sent.dropped) return;
      if (!this.#turns.has(result.turnId) || this.#cut.has(result.turnId)) {
        this.#turns.set(result.turnId, new Sentences());
      }
      this.#cut.delete(result.turnId);
      const early = this.#early.filter(
        (event) => 'turnId' in event && event.turnId === result.turnId && event.seq > result.seq,
      );
      this.#early = this.#early.filter((event) => !('turnId' in event && event.turnId === result.turnId));
      for (const event of early) this.event(event);
    } else if ('turnId' in result) {
      sent.turnId = result.turnId;
      if (sent.dropped) {
        this.#parts.reading?.(result.turnId, 'off');
        return;
      }
      this.#turns.set(result.turnId, new Sentences());
      this.#parts.reading?.(result.turnId, 'on');
      if (this.#parts.timing) {
        const timing: PanelTiming = { turnId: result.turnId, sent: this.#now() - at };
        if (closedMs !== undefined) timing.closed = closedMs;
        if (turn.complete !== undefined) timing.complete = turn.complete;
        this.#clocks.set(result.turnId, { at, timing, spoke: false, told: false });
      }
      const early = this.#early.filter((event) => 'turnId' in event && event.turnId === result.turnId);
      this.#early = this.#early.filter((event) => !early.includes(event));
      for (const event of early) this.event(event);
    } else if ('answered' in result) {
      const turn = this.#actionTurns.get(result.answered);
      if (turn && !this.#turns.has(turn)) this.#turns.set(turn, new Sentences());
    } else if ('closed' in result) {
      this.#say(this.#parts.lines.closedAlready);
    }
  }

  event(event: StoredEvent): void {
    if (event.type === 'turn-end') {
      for (const sent of this.#voiced.filter((each) => each.turnId === event.turnId)) this.#forget(sent);
    }
    if (
      (event.type === 'text-delta' ||
        event.type === 'text-end' ||
        event.type === 'snippet' ||
        event.type === 'reaction' ||
        event.type === 'turn-end') &&
      !this.#turns.has(event.turnId)
    ) {
      this.#early.push(event);
      if (this.#early.length > EARLY_KEPT) this.#early.shift();
    }
    if (
      (event.type === 'turn-start' || event.type === 'turn-add') &&
      isLive(event, this.#openedAt) &&
      !this.#byVoice(event) &&
      (this.#parts.speaks?.() ?? true)
    ) {
      if (this.#turns.has(event.turnId)) return;
      this.#turns.set(event.turnId, new Sentences());
      if (this.#hearing) this.#cut.add(event.turnId);
      else this.#parts.reading?.(event.turnId, 'on');
      return;
    }
    const last = this.#sent;
    if (event.type === 'turn-start' && last && last.turnId === null && event.text === last.text) {
      last.turnId = event.turnId;
      if (!last.dropped) this.#parts.reading?.(event.turnId, 'on');
    }
    if (event.type === 'turn-add' && last && last.turnId === null && event.text === last.text) {
      last.turnId = event.turnId;
      last.added = true;
    }
    if (last?.turnId && 'turnId' in event && event.turnId === last.turnId) {
      if (event.type === 'text-delta') last.begun = true;
      if (event.type === 'reaction') last.spoken = true;
      if (event.type === 'action' || event.type === 'visual' || (event.type === 'tool' && event.phase === 'start')) {
        last.acted = true;
      }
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
      case 'snippet': {
        const sentences = this.#cut.has(event.turnId) ? undefined : this.#turns.get(event.turnId);
        if (sentences) for (const sentence of sentences.flush()) this.#say(sentence, event.turnId);
        return;
      }
      case 'text-end': {
        if (this.#cut.delete(event.turnId)) {
          if (this.#turns.has(event.turnId)) this.#turns.set(event.turnId, new Sentences());
          return;
        }
        const sentences = this.#turns.get(event.turnId);
        if (sentences) for (const sentence of sentences.flush()) this.#say(sentence, event.turnId);
        return;
      }
      case 'reaction': {
        if (this.#cut.has(event.turnId) || !this.#turns.has(event.turnId)) return;
        this.#parts.react?.(event.emoji);
        return;
      }
      case 'action': {
        this.#open.add(event.actionId);
        this.#actionTurns.set(event.actionId, event.turnId);
        const sentences =
          event.turnId === null || this.#cut.has(event.turnId) ? undefined : this.#turns.get(event.turnId);
        if (!sentences) return;
        for (const sentence of sentences.flush()) this.#say(sentence, event.turnId ?? undefined);
        this.#say(event.spoken, event.turnId ?? undefined);
        return;
      }
      case 'action-closed':
        this.#open.delete(event.actionId);
        return;
      case 'notice':
        if (this.#turns.size === 0 || SHOWN_ONLY.has(event.kind)) return;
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
        if (clock && (cut || !clock.spoke)) this.#tell(event.turnId, clock);
        if (cut) {
          this.#parts.reading?.(event.turnId, 'off');
          return;
        }
        for (const sentence of sentences.flush()) this.#say(sentence, event.turnId);
        this.#parts.reading?.(event.turnId, 'ended');
        if (event.reason !== 'failed') return;
        this.#say(this.#parts.lines.answerFailed);
        for (const message of untold) this.#say(message);
        return;
      }
      case 'cleared':
        this.#early = [];
        this.#untold.length = 0;
        this.#warmedAt = this.#now();
        this.#parts.warm?.();
        return;
      default:
        return;
    }
  }

  #byVoice(event: { turnId: string; text: string }): boolean {
    const sent = this.#voiced.find(
      (each) => each.turnId === event.turnId || (each.turnId === null && each.text === event.text),
    );
    if (sent && sent.turnId === null) sent.turnId = event.turnId;
    return sent !== undefined;
  }

  #forget(sent: Sent): void {
    const at = this.#voiced.indexOf(sent);
    if (at >= 0) this.#voiced.splice(at, 1);
  }

  cutIn(): void {
    this.#held.length = 0;
    this.#parts.hush();
    if (this.#open.size > 0) return;
    for (const turn of this.#turns.keys()) {
      if (this.#cut.has(turn)) continue;
      this.#cut.add(turn);
      this.#parts.reading?.(turn, 'off');
    }
  }

  #carriesOn(sent: Sent): boolean {
    return !sent.spoken && !sent.acted && !sent.added && this.#open.size === 0;
  }

  #say(text: string, turnId?: string): void {
    if (this.#ownerTurn) {
      this.#held.push({ text, turnId });
      return;
    }
    const shown = pathsByName(text).trim();
    if (!shown) return;
    const sent = this.#sent;
    if (sent && turnId !== undefined && sent.turnId === turnId) sent.spoken = true;
    const line = readAloud(shown, this.words).trim();
    if (!line) return;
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

  #tell(turnId: string, clock: Clock): void {
    this.#clocks.delete(turnId);
    if (clock.told) return;
    clock.told = true;
    this.#parts.timing?.(clock.timing);
  }

  #now(): number {
    return this.#parts.now?.() ?? performance.now();
  }

  #look(): Promise<Looking> {
    return this.#parts.look?.() ?? Promise.resolve(LOOKING_AT_NOTHING);
  }
}
