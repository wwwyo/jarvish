// Each turn as one OpenTelemetry trace (telemetry.ts), so the wait between the owner's last word and Jarvis's voice
// can be read part by part in the owner's collector. The wrapper times its own part: from the message to the
// harness taking it, the first step, the first words and the end. The harness adds what happened inside it: how
// long Claude Code took to send the model its request and where that time went, the model's first token, how long
// it thought, the requests and steps before the first words, the slowest step, the prompt cache, the model and its
// effort. The panel sends its part of a turn started by voice: how long the turn took to close after the owner
// stopped, the words' way here, and from the first words to the first sentence's sound, as spans of the same trace.
// Only numbers and names are sent, never what was said. Nothing is measured while no collector is set.
import { z } from 'zod';

import { type Attributes, type Span, type SpanEvent, spanIdOf, traceIdOf, type Traces } from './telemetry.ts';

/** At most this many turns are timed at once; an older one that never ended is dropped. */
const MAX_TURNS = 20;
/** The turns whose start is kept after they end, so the panel's part can be placed beside them. */
const MAX_ENDED = 20;

/** The trace's root span, the turn itself. */
const TURN = 'jarvis.turn';

export interface TurnMarks {
  conversationId: string;
  /** The message reached the wrapper, in milliseconds since the epoch. */
  received: number;
  /** It waited behind another message for this long. */
  queued: number;
  /** The harness was not running and started for this message. */
  cold: boolean;
  handed?: number;
  /** The harness's own session (Claude Code's session id), to find its own traces beside this one. */
  session?: string;
  firstStep?: number;
  firstWords?: number;
  /** What the harness measured inside it. */
  harness?: HarnessTiming;
}

/** What a harness measured of a turn, in milliseconds from when it took the words. Every part is optional. */
export interface HarnessTiming {
  /** Its first request to the model went out (Claude Code's own preparation: hooks, the prompt, the tools). */
  request?: number;
  /** Where the time before that request went, the largest parts first. */
  requestParts?: { name: string; ms: number }[];
  /** The model's first token of the turn (thinking included). */
  firstToken?: number;
  /** How long the model thought before its first words. */
  thought?: number;
  /** The requests to the model up to the first words (each step costs one more). */
  requests?: number;
  /** The steps taken before the first words, by tool name. */
  stepsBefore?: string[];
  /** The slowest step of the turn: its permission question (or auto mode's check) and its run. */
  slowestStep?: { name: string; ms: number };
  /** The first request's prompt: read from the cache, written to it, and sent without it, in tokens. */
  cache?: { read: number; written: number; fresh: number };
  model?: string;
  effort?: string;
}

/** What the panel measured for a turn started by voice, in milliseconds. */
export const panelTimingBody = z
  .object({
    turnId: z.string().min(1).max(100),
    /** From the owner's last sound to the turn closing with its words (end of turn, then the transcription). */
    closed: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the wrapper taking its words. */
    sent: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the answer's first words on the panel. */
    firstWords: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the first sentence (or piece) handed to the voice. */
    firstSentence: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the first sound of Jarvis's voice. */
    firstSound: z.number().min(0).max(600_000).optional(),
    /** How long the voice took to read that first piece into sound. */
    reading: z.number().min(0).max(600_000).optional(),
    /** Smart Turn was sure the owner had finished; false when silence alone ended the turn (the longer wait). */
    complete: z.boolean().optional(),
  })
  .strict();
export type PanelTiming = z.infer<typeof panelTimingBody>;

export interface TurnTimingsOptions {
  /** Where the traces go; null while no collector is set, and then nothing is measured. */
  traces: Traces | null;
  /** The harness's name, on every turn. */
  harness?: string;
  /** Milliseconds since the epoch. */
  now?: () => number;
}

export class TurnTimings {
  readonly #traces: Traces | null;
  readonly #harness: string | undefined;
  readonly #now: () => number;
  readonly #turns = new Map<string, TurnMarks>();
  /** When each recent turn's message arrived, by turn. */
  readonly #ended = new Map<string, TurnMarks>();

  constructor(options: TurnTimingsOptions) {
    this.#traces = options.traces;
    this.#harness = options.harness;
    this.#now = options.now ?? (() => performance.timeOrigin + performance.now());
  }

  now(): number {
    return this.#now();
  }

  /** True while the turns are traced: the harness then measures inside it too. */
  get on(): boolean {
    return this.#traces !== null;
  }

  /** A turn starts: its message arrived at `received` and the harness was (not) running. */
  start(turnId: string, conversationId: string, received: number, cold: boolean): void {
    if (!this.on) return;
    this.#turns.set(turnId, { conversationId, received, queued: this.#now() - received, cold });
    trim(this.#turns, MAX_TURNS);
  }

  handed(turnId: string, session?: string): void {
    const marks = this.#turns.get(turnId);
    if (!marks) return;
    marks.handed ??= this.#now() - marks.received;
    if (session) marks.session = session;
  }

  step(turnId: string): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.firstStep ??= this.#now() - marks.received;
  }

  words(turnId: string): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.firstWords ??= this.#now() - marks.received;
  }

  /** What the harness measured inside it, sent with the turn. */
  harness(turnId: string, timing: HarnessTiming): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.harness = timing;
  }

  /** The turn ended: its spans go to the collector. */
  end(turnId: string, reason: string): void {
    const marks = this.#turns.get(turnId);
    if (!marks || !this.#traces) return;
    this.#turns.delete(turnId);
    this.#ended.set(turnId, marks);
    trim(this.#ended, MAX_ENDED);
    void this.#traces.send(turnSpans(turnId, marks, reason, this.#now(), this.#harness));
  }

  /** What the panel measured for a voice turn: its spans, in the turn's trace. */
  panel(timing: PanelTiming): void {
    if (!this.#traces) return;
    const marks = this.#turns.get(timing.turnId) ?? this.#ended.get(timing.turnId);
    if (!marks) return;
    void this.#traces.send(voiceSpans(timing, marks.received));
  }
}

function trim(map: Map<string, TurnMarks>, max: number): void {
  for (const old of map.keys()) {
    if (map.size <= max) break;
    map.delete(old);
  }
}

/** The turn's root span and its parts, from the wrapper's marks and what the harness measured. */
export function turnSpans(turnId: string, marks: TurnMarks, reason: string, now: number, harness?: string): Span[] {
  const traceId = traceIdOf(turnId);
  const root = spanIdOf(turnId, TURN);
  const at = (ms: number): number => marks.received + ms;
  const inside = marks.harness ?? {};
  const events: SpanEvent[] = [];
  if (marks.firstStep !== undefined) events.push({ name: 'first step', at: at(marks.firstStep) });
  if (marks.firstWords !== undefined) events.push({ name: 'first words', at: at(marks.firstWords) });
  const handedAt = marks.handed === undefined ? undefined : at(marks.handed);
  if (handedAt !== undefined && inside.firstToken !== undefined) {
    events.push({ name: 'first token', at: handedAt + inside.firstToken });
  }
  const attributes: Attributes = {
    'session.id': marks.session,
    'jarvis.conversation.id': marks.conversationId,
    'jarvis.harness': harness,
    'jarvis.turn.end': reason,
    'jarvis.turn.queued_ms': whole(marks.queued),
    'jarvis.turn.cold': marks.cold,
    'jarvis.turn.handed_ms': whole(marks.handed),
    'jarvis.turn.first_step_ms': whole(marks.firstStep),
    'jarvis.turn.first_words_ms': whole(marks.firstWords),
    'gen_ai.request.model': inside.model,
    'jarvis.model.effort': inside.effort,
    'jarvis.model.first_token_ms': whole(inside.firstToken),
    'jarvis.model.thought_ms': whole(inside.thought),
    'jarvis.model.requests_before_words': inside.requests,
    'jarvis.steps_before_words': inside.stepsBefore,
    'jarvis.slowest_step.name': inside.slowestStep?.name,
    'jarvis.slowest_step.ms': whole(inside.slowestStep?.ms),
    'gen_ai.usage.cache_read_input_tokens': inside.cache?.read,
    'gen_ai.usage.cache_creation_input_tokens': inside.cache?.written,
    'gen_ai.usage.input_tokens': inside.cache?.fresh,
  };
  const spans: Span[] = [{ traceId, spanId: root, name: TURN, start: marks.received, end: now, attributes, events }];
  const child = (name: string, start: number, end: number, extra?: Attributes): void => {
    spans.push({ traceId, spanId: spanIdOf(turnId, name), parentSpanId: root, name, start, end, attributes: extra });
  };
  if (marks.queued >= 1) child('jarvis.queue', marks.received, at(marks.queued));
  if (handedAt !== undefined) child('jarvis.hand over', at(marks.queued), handedAt, { 'jarvis.turn.cold': marks.cold });
  if (handedAt !== undefined && inside.request !== undefined) {
    const parts: Attributes = {};
    for (const part of inside.requestParts ?? []) parts[`claude_code.prepare.${part.name}_ms`] = whole(part.ms);
    child('claude_code.prepare', handedAt, handedAt + inside.request, parts);
  }
  if (handedAt !== undefined && inside.request !== undefined && inside.firstToken !== undefined) {
    child('model.first token', handedAt + inside.request, handedAt + inside.firstToken);
  }
  return spans;
}

/**
 * The panel's part of a voice turn, placed by when the wrapper got its words: the turn closed `sent` before that.
 * From the owner's last sound to the turn closing, the words' way here, and the voice up to its first sound.
 */
export function voiceSpans(timing: PanelTiming, received: number): Span[] {
  const traceId = traceIdOf(timing.turnId);
  const closed = received - (timing.sent ?? 0);
  const lastSound = closed - (timing.closed ?? 0);
  const marks = [timing.firstWords, timing.firstSentence, timing.firstSound].filter((ms) => ms !== undefined);
  const end = closed + Math.max(timing.sent ?? 0, ...marks);
  const voice = spanIdOf(timing.turnId, 'jarvis.voice');
  const events: SpanEvent[] = [];
  if (timing.firstWords !== undefined) events.push({ name: 'first words shown', at: closed + timing.firstWords });
  if (timing.firstSentence !== undefined) {
    events.push({ name: 'first piece to the voice', at: closed + timing.firstSentence });
  }
  if (timing.firstSound !== undefined) events.push({ name: 'first sound', at: closed + timing.firstSound });
  const spans: Span[] = [
    {
      traceId,
      spanId: voice,
      parentSpanId: spanIdOf(timing.turnId, TURN),
      name: 'jarvis.voice',
      start: lastSound,
      end,
      attributes: {
        'jarvis.voice.complete': timing.complete,
        'jarvis.voice.closed_ms': whole(timing.closed),
        'jarvis.voice.sent_ms': whole(timing.sent),
        'jarvis.voice.first_words_ms': whole(timing.firstWords),
        'jarvis.voice.first_piece_ms': whole(timing.firstSentence),
        'jarvis.voice.first_sound_ms': whole(timing.firstSound),
        'jarvis.voice.reading_ms': whole(timing.reading),
      },
      events,
    },
  ];
  const child = (name: string, start: number, end: number, attributes?: Attributes): void => {
    spans.push({
      traceId,
      spanId: spanIdOf(timing.turnId, name),
      parentSpanId: voice,
      name,
      start,
      end,
      attributes,
    });
  };
  if (timing.closed !== undefined) {
    child('jarvis.voice.end of turn', lastSound, closed, { 'jarvis.voice.complete': timing.complete });
  }
  if (timing.sent !== undefined) child('jarvis.voice.to the wrapper', closed, received);
  if (timing.firstSound !== undefined && timing.reading !== undefined) {
    child('jarvis.voice.reading', closed + timing.firstSound - timing.reading, closed + timing.firstSound);
  }
  return spans;
}

function whole(ms: number | undefined): number | undefined {
  return ms === undefined ? undefined : Math.round(ms);
}
