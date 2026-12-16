import { z } from 'zod';

import { type Attributes, type Span, type SpanEvent, spanIdOf, traceIdOf, type Traces } from './telemetry.ts';

const MAX_TURNS = 20;
const MAX_ENDED = 20;

const TURN = 'meow.turn';

export interface TurnMarks {
  conversationId: string;
  received: number;
  queued: number;
  cold: boolean;
  spoken: boolean;
  voice?: TurnTiming;
  logged?: boolean;
  handed?: number;
  session?: string;
  firstStep?: number;
  firstWords?: number;
  harness?: HarnessTiming;
  end?: string;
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
  firstCall?: FirstCall;
}

export interface FirstCall {
  name: string;
  start: number;
  decided?: number;
  done?: number;
}

const ms = z.number().min(0).max(600_000);

const turnTimingBody = z
  .object({
    turnId: z.string().min(1).max(100),
    closed: ms.optional(),
    waited: ms.optional(),
    transcribed: ms.optional(),
    checked: ms.optional(),
    sent: ms.optional(),
    firstWords: ms.optional(),
    complete: z.boolean().optional(),
  })
  .strict();
export type TurnTiming = z.infer<typeof turnTimingBody>;

const commandTimingBody = z
  .object({
    command: z.literal(true),
    closed: ms.optional(),
    waited: ms.optional(),
    transcribed: ms.optional(),
    checked: ms,
    ran: ms,
  })
  .strict();
export type CommandTiming = z.infer<typeof commandTimingBody>;

export const panelTimingBody = z.union([turnTimingBody, commandTimingBody]);
export type PanelTiming = z.infer<typeof panelTimingBody>;

export const LATENCY_LINE = '[meow] latency';

export const TURN_SEGMENTS = [
  'endOfTurn',
  'transcribe',
  'check',
  'reach',
  'queue',
  'handOver',
  'prepare',
  'firstToken',
  'writeCall',
  'control',
  'run',
] as const;
export const COMMAND_SEGMENTS = ['endOfTurn', 'transcribe', 'check', 'run'] as const;

export interface TurnTimingsOptions {
  traces: Traces | null;
  harness?: string;
  now?: () => number;
  log?: (line: string) => void;
}

export class TurnTimings {
  readonly #traces: Traces | null;
  readonly #harness: string | undefined;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #turns = new Map<string, TurnMarks>();
  readonly #ended = new Map<string, TurnMarks>();

  constructor(options: TurnTimingsOptions) {
    this.#traces = options.traces;
    this.#harness = options.harness;
    this.#now = options.now ?? (() => performance.timeOrigin + performance.now());
    this.#log = options.log ?? ((line) => console.log(line));
  }

  now(): number {
    return this.#now();
  }

  get on(): boolean {
    return this.#traces !== null;
  }

  start(turnId: string, conversationId: string, received: number, cold: boolean, spoken = false): void {
    this.#turns.set(turnId, { conversationId, received, queued: this.#now() - received, cold, spoken });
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
    if (!marks) return;
    this.#turns.delete(turnId);
    marks.end = reason;
    this.#ended.set(turnId, marks);
    trim(this.#ended, MAX_ENDED);
    if (!marks.spoken || marks.voice) this.#line(turnId, marks);
    if (this.#traces) void this.#traces.send(turnSpans(turnId, marks, reason, this.#now(), this.#harness));
  }

  panel(timing: PanelTiming): void {
    if ('command' in timing) {
      this.#log(
        `${LATENCY_LINE} ${JSON.stringify({ kind: 'command', at: this.#at(), ms: commandLatency(timing), waited: timing.waited })}`,
      );
      return;
    }
    const ended = this.#ended.get(timing.turnId);
    const marks = this.#turns.get(timing.turnId) ?? ended;
    if (!marks) return;
    marks.voice = timing;
    if (ended) this.#line(timing.turnId, ended);
    if (this.#traces) void this.#traces.send(voiceSpans(timing, marks.received));
  }

  #line(turnId: string, marks: TurnMarks): void {
    if (marks.logged) return;
    marks.logged = true;
    const inside = marks.harness ?? {};
    const line = {
      kind: 'turn',
      at: this.#at(),
      turn: turnId,
      end: marks.end,
      spoken: marks.spoken,
      cold: marks.cold,
      ms: turnLatency(marks),
      waited: marks.voice?.waited,
      tool: inside.firstCall?.name,
      stepsBefore: inside.stepsBefore,
      requests: inside.requests,
      model: inside.model,
      effort: inside.effort,
    };
    this.#log(`${LATENCY_LINE} ${JSON.stringify(line)}`);
  }

  #at(): string {
    return new Date(this.#now()).toISOString();
  }
}

type Segments<Names extends readonly string[]> = Partial<Record<Names[number], number>>;

function gap(from: number | undefined, to: number | undefined): number | undefined {
  return from === undefined || to === undefined ? undefined : to - from;
}

function rounded<Names extends readonly string[]>(segments: Segments<Names>): Segments<Names> {
  const kept: Segments<Names> = {};
  for (const [name, value] of Object.entries(segments) as [Names[number], number | undefined][]) {
    if (value !== undefined) kept[name] = Math.round(value);
  }
  return kept;
}

function heardSegments(timing: { closed?: number; transcribed?: number }): {
  endOfTurn?: number;
  transcribe?: number;
} {
  return {
    endOfTurn: timing.transcribed === undefined ? timing.closed : gap(timing.transcribed, timing.closed),
    transcribe: timing.transcribed,
  };
}

export function turnLatency(marks: TurnMarks): Segments<typeof TURN_SEGMENTS> {
  const voice: Partial<TurnTiming> = marks.voice ?? {};
  const inside = marks.harness ?? {};
  const call = inside.firstCall;
  return rounded<typeof TURN_SEGMENTS>({
    ...heardSegments(voice),
    check: voice.checked,
    reach: gap(marks.handed, voice.sent),
    queue: marks.queued,
    handOver: gap(marks.queued, marks.handed),
    prepare: inside.request,
    firstToken: gap(inside.request ?? 0, inside.firstToken),
    writeCall: gap(inside.firstToken, call?.start),
    control: gap(call?.start, call?.decided),
    run: gap(call?.decided, call?.done),
  });
}

export function commandLatency(timing: CommandTiming): Segments<typeof COMMAND_SEGMENTS> {
  return rounded<typeof COMMAND_SEGMENTS>({ ...heardSegments(timing), check: timing.checked, run: timing.ran });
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
    'meow.conversation.id': marks.conversationId,
    'meow.harness': harness,
    'meow.turn.end': reason,
    'meow.turn.queued_ms': whole(marks.queued),
    'meow.turn.cold': marks.cold,
    'meow.turn.handed_ms': whole(marks.handed),
    'meow.turn.first_step_ms': whole(marks.firstStep),
    'meow.turn.first_words_ms': whole(marks.firstWords),
    'gen_ai.request.model': inside.model,
    'meow.model.effort': inside.effort,
    'meow.model.first_token_ms': whole(inside.firstToken),
    'meow.model.thought_ms': whole(inside.thought),
    'meow.model.requests_before_words': inside.requests,
    'meow.steps_before_words': inside.stepsBefore,
    'meow.slowest_step.name': inside.slowestStep?.name,
    'meow.slowest_step.ms': whole(inside.slowestStep?.ms),
    'gen_ai.usage.cache_read_input_tokens': inside.cache?.read,
    'gen_ai.usage.cache_creation_input_tokens': inside.cache?.written,
    'gen_ai.usage.input_tokens': inside.cache?.fresh,
  };
  const spans: Span[] = [{ traceId, spanId: root, name: TURN, start: marks.received, end: now, attributes, events }];
  const child = (name: string, start: number, end: number, extra?: Attributes): void => {
    spans.push({ traceId, spanId: spanIdOf(turnId, name), parentSpanId: root, name, start, end, attributes: extra });
  };
  if (marks.queued >= 1) child('meow.queue', marks.received, at(marks.queued));
  if (handedAt !== undefined) child('meow.hand over', at(marks.queued), handedAt, { 'meow.turn.cold': marks.cold });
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

export function voiceSpans(timing: TurnTiming, received: number): Span[] {
  const traceId = traceIdOf(timing.turnId);
  const closed = received - (timing.sent ?? 0);
  const lastSound = closed - (timing.closed ?? 0);
  const end = closed + Math.max(timing.sent ?? 0, timing.firstWords ?? 0);
  const voice = spanIdOf(timing.turnId, 'meow.voice');
  const events: SpanEvent[] = [];
  if (timing.firstWords !== undefined) events.push({ name: 'first words shown', at: closed + timing.firstWords });
  const spans: Span[] = [
    {
      traceId,
      spanId: voice,
      parentSpanId: spanIdOf(timing.turnId, TURN),
      name: 'meow.voice',
      start: lastSound,
      end,
      attributes: {
        'meow.voice.complete': timing.complete,
        'meow.voice.closed_ms': whole(timing.closed),
        'meow.voice.sent_ms': whole(timing.sent),
        'meow.voice.first_words_ms': whole(timing.firstWords),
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
    child('meow.voice.end of turn', lastSound, closed, { 'meow.voice.complete': timing.complete });
  }
  if (timing.sent !== undefined) child('meow.voice.to the wrapper', closed, received);
  return spans;
}

function whole(ms: number | undefined): number | undefined {
  return ms === undefined ? undefined : Math.round(ms);
}
