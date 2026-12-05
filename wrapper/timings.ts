import { z } from 'zod';

import { type Attributes, type Span, type SpanEvent, spanIdOf, traceIdOf, type Traces } from './telemetry.ts';

const MAX_TURNS = 20;
const MAX_ENDED = 20;

const TURN = 'jarvis.turn';

export interface TurnMarks {
  conversationId: string;
  received: number;
  queued: number;
  cold: boolean;
  handed?: number;
  session?: string;
  firstStep?: number;
  firstWords?: number;
  harness?: HarnessTiming;
}

export interface HarnessTiming {
  request?: number;
  requestParts?: { name: string; ms: number }[];
  firstToken?: number;
  thought?: number;
  requests?: number;
  stepsBefore?: string[];
  slowestStep?: { name: string; ms: number };
  cache?: { read: number; written: number; fresh: number };
  model?: string;
  effort?: string;
}

export const panelTimingBody = z
  .object({
    turnId: z.string().min(1).max(100),
    closed: z.number().min(0).max(600_000).optional(),
    sent: z.number().min(0).max(600_000).optional(),
    firstWords: z.number().min(0).max(600_000).optional(),
    firstSentence: z.number().min(0).max(600_000).optional(),
    firstSound: z.number().min(0).max(600_000).optional(),
    reading: z.number().min(0).max(600_000).optional(),
    complete: z.boolean().optional(),
  })
  .strict();
export type PanelTiming = z.infer<typeof panelTimingBody>;

export interface TurnTimingsOptions {
  traces: Traces | null;
  harness?: string;
  now?: () => number;
}

export class TurnTimings {
  readonly #traces: Traces | null;
  readonly #harness: string | undefined;
  readonly #now: () => number;
  readonly #turns = new Map<string, TurnMarks>();
  readonly #ended = new Map<string, TurnMarks>();

  constructor(options: TurnTimingsOptions) {
    this.#traces = options.traces;
    this.#harness = options.harness;
    this.#now = options.now ?? (() => performance.timeOrigin + performance.now());
  }

  now(): number {
    return this.#now();
  }

  get on(): boolean {
    return this.#traces !== null;
  }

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

  harness(turnId: string, timing: HarnessTiming): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.harness = timing;
  }

  end(turnId: string, reason: string): void {
    const marks = this.#turns.get(turnId);
    if (!marks || !this.#traces) return;
    this.#turns.delete(turnId);
    this.#ended.set(turnId, marks);
    trim(this.#ended, MAX_ENDED);
    void this.#traces.send(turnSpans(turnId, marks, reason, this.#now(), this.#harness));
  }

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
