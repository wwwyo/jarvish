import type { TurnTiming } from '@meow/server/timings.ts';
import { type Looking, LOOKING_AT_NOTHING, type Pointing } from '@meow/shared/edge-card.ts';

import type { SendResult, StoredEvent } from './wrapper.ts';

const CLOCK_SLACK_MS = 2_000;

export function isLive(event: Pick<StoredEvent, 'at'>, openedAt: number): boolean {
  const at = event.at ? Date.parse(event.at) : Number.NaN;
  return Number.isFinite(at) && at >= openedAt - CLOCK_SLACK_MS;
}

export interface TalkParts {
  send(text: string, looking: Looking): Promise<SendResult>;
  look?(): Promise<Looking>;
  point?(): Promise<Pointing>;
  abort(): Promise<void>;
  unsent?(text: string, looking: Looking): void;
  listening?(): boolean;
  react?(emoji: string): void;
  warm?(): void;
  timing?(timing: TurnTiming): void;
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
  shown: boolean;
  acted: boolean;
  added: boolean;
}

export type HeardTiming = Pick<TurnTiming, 'closed' | 'waited' | 'transcribed' | 'checked'>;

export interface HeardTurn {
  timing?: HeardTiming;
  complete?: boolean;
  looking?: Promise<Looking> | null;
  pointing?: Promise<Pointing> | null;
}

export function joined(before: string, after: string): string {
  const a = before.trimEnd();
  const b = after.trimStart();
  if (!a || !b) return a + b;
  const close = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。！？]/u;
  return close.test(a.at(-1) ?? '') || close.test(b[0] ?? '') ? a + b : `${a} ${b}`;
}

const WARM_EVERY_MS = 5_000;

const NOT_POINTING: Pointing = { pointer: null };

interface Clock {
  at: number;
  timing: TurnTiming;
}

const EARLY_KEPT = 200;

export class Talk {
  readonly #parts: TalkParts;
  readonly #turns = new Set<string>();
  readonly #open = new Set<string>();
  readonly #actionTurns = new Map<string, string | null>();
  #early: StoredEvent[] = [];
  readonly #clocks = new Map<string, Clock>();
  #warmedAt = Number.NEGATIVE_INFINITY;
  #sent: Sent | null = null;
  readonly #voiced: Sent[] = [];
  #continuing: Sent | null = null;
  #ownerTurn = false;
  #looking: Promise<Looking> | null = null;
  #pointing: Promise<Pointing> | null = null;
  readonly #openedAt: number;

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
    this.#pointing = null;
    this.#ownerTurn = true;
    const sent = this.#sent;
    this.#continuing = sent && this.#carriesOn(sent) ? sent : null;
  }

  settled(): void {
    if (!this.#ownerTurn) return;
    this.#ownerTurn = false;
    const sent = this.#sent;
    if (sent?.begun) sent.shown = true;
  }

  stopped(): void {
    this.#pointing = this.#parts.point?.() ?? null;
  }

  pointingAtStop(): Promise<Pointing> | null {
    const pointing = this.#pointing;
    this.#pointing = null;
    return pointing;
  }

  took(): Promise<Looking> | null {
    const looking = this.#looking;
    this.#looking = null;
    return looking;
  }

  async heard(words: string, turn: HeardTurn = {}): Promise<void> {
    this.#ownerTurn = false;
    const { complete = false } = turn;
    const at = this.#now();
    const pointing = turn.pointing ?? this.#parts.point?.() ?? Promise.resolve(NOT_POINTING);
    const from = this.#continuing;
    this.#continuing = null;
    let seenAtStart = turn.looking ?? this.#look();
    let full = words;
    if (from && from === this.#sent && this.#carriesOn(from)) {
      seenAtStart = from.looking;
      from.dropped = true;
      full = from.complete || from.begun ? `${from.text.trimEnd()}\n${words.trimStart()}` : joined(from.text, words);
      if (from.turnId) this.#turns.delete(from.turnId);
      await this.#parts.abort().catch((error) => console.warn('[meow] voice: abort:', error));
    }
    const looking = Promise.all([seenAtStart, pointing]).then(([seen, at]) => ({ ...seen, ...at }));
    const sent: Sent = {
      text: full,
      looking,
      at,
      turnId: null,
      dropped: false,
      complete,
      begun: false,
      shown: false,
      acted: false,
      added: false,
    };
    this.#sent = sent;
    this.#voiced.push(sent);
    const seen = await looking;
    let result: SendResult;
    try {
      result = await this.#parts.send(full, seen);
    } catch (error) {
      console.warn('[meow] voice: could not send the words:', error);
      if (!sent.dropped) this.#forget(sent);
      if (this.#sent === sent) this.#sent = null;
      this.#parts.unsent?.(full, seen);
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
      this.#turns.add(result.turnId);
      const early = this.#early.filter(
        (event) => 'turnId' in event && event.turnId === result.turnId && event.seq > result.seq,
      );
      this.#early = this.#early.filter((event) => !('turnId' in event && event.turnId === result.turnId));
      for (const event of early) this.event(event);
    } else if ('turnId' in result) {
      sent.turnId = result.turnId;
      if (sent.dropped) return;
      this.#turns.add(result.turnId);
      if (this.#parts.timing) {
        const timing: TurnTiming = { turnId: result.turnId, ...turn.timing, sent: this.#now() - at };
        if (turn.complete !== undefined) timing.complete = turn.complete;
        this.#clocks.set(result.turnId, { at, timing });
      }
      const early = this.#early.filter((event) => 'turnId' in event && event.turnId === result.turnId);
      this.#early = this.#early.filter((event) => !early.includes(event));
      for (const event of early) this.event(event);
    } else if ('answered' in result) {
      const turn = this.#actionTurns.get(result.answered);
      if (turn) this.#turns.add(turn);
    }
  }

  event(event: StoredEvent): void {
    if (event.type === 'turn-end') {
      for (const sent of this.#voiced.filter((each) => each.turnId === event.turnId)) this.#forget(sent);
    }
    if (
      (event.type === 'text-delta' || event.type === 'reaction' || event.type === 'turn-end') &&
      !this.#turns.has(event.turnId)
    ) {
      this.#early.push(event);
      if (this.#early.length > EARLY_KEPT) this.#early.shift();
    }
    if (
      (event.type === 'turn-start' || event.type === 'turn-add') &&
      isLive(event, this.#openedAt) &&
      !this.#byVoice(event) &&
      (this.#parts.listening?.() ?? true)
    ) {
      this.#turns.add(event.turnId);
      return;
    }
    const last = this.#sent;
    if (event.type === 'turn-start' && last && last.turnId === null && event.text === last.text) {
      last.turnId = event.turnId;
    }
    if (event.type === 'turn-add' && last && last.turnId === null && event.text === last.text) {
      last.turnId = event.turnId;
      last.added = true;
    }
    if (last?.turnId && 'turnId' in event && event.turnId === last.turnId) {
      if (event.type === 'text-delta') {
        last.begun = true;
        if (!this.#ownerTurn) last.shown = true;
      }
      if (event.type === 'reaction') last.shown = true;
      if (event.type === 'action' || event.type === 'frame' || (event.type === 'tool' && event.phase === 'start')) {
        last.acted = true;
      }
    }
    switch (event.type) {
      case 'text-delta': {
        const clock = this.#turns.has(event.turnId) ? this.#clocks.get(event.turnId) : undefined;
        if (!clock) return;
        clock.timing.firstWords = this.#now() - clock.at;
        this.#tell(event.turnId, clock);
        return;
      }
      case 'reaction':
        if (this.#turns.has(event.turnId)) this.#parts.react?.(event.emoji);
        return;
      case 'action':
        this.#open.add(event.actionId);
        this.#actionTurns.set(event.actionId, event.turnId);
        return;
      case 'action-closed':
        this.#open.delete(event.actionId);
        return;
      case 'turn-end': {
        this.#turns.delete(event.turnId);
        const clock = this.#clocks.get(event.turnId);
        if (clock) this.#tell(event.turnId, clock);
        return;
      }
      case 'cleared':
        this.#early = [];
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

  #carriesOn(sent: Sent): boolean {
    return !sent.shown && !sent.acted && !sent.added && this.#open.size === 0;
  }

  #tell(turnId: string, clock: Clock): void {
    this.#clocks.delete(turnId);
    this.#parts.timing?.(clock.timing);
  }

  #now(): number {
    return this.#parts.now?.() ?? performance.now();
  }

  #look(): Promise<Looking> {
    return this.#parts.look?.() ?? Promise.resolve(LOOKING_AT_NOTHING);
  }
}
