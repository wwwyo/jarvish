import { describe, expect, it } from 'vitest';

import { spanIdOf, traceIdOf } from '../telemetry.ts';
import { LATENCY_LINE, panelTimingBody, TurnTimings } from '../timings.ts';
import { collector } from './helpers.ts';

const T0 = 1_800_000_000_000;

function timings(on = true) {
  const sink = collector();
  let clock = T0;
  const logged: string[] = [];
  const t = new TurnTimings({
    traces: on ? sink.traces : null,
    harness: 'claude-code',
    now: () => clock,
    log: (line) => logged.push(line),
  });
  return {
    t,
    ...sink,
    lines: () =>
      logged.map((line) => {
        expect(line.startsWith(`${LATENCY_LINE} `)).toBe(true);
        return JSON.parse(line.slice(LATENCY_LINE.length + 1)) as Record<string, unknown>;
      }),
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe('turn timings', () => {
  it('sends each turn as one trace, part by part, with only numbers and names', async () => {
    const { t, spans, tick } = timings();
    t.start('turn-1', 'c1', T0, true);
    tick(1_200);
    t.handed('turn-1', 'session-1');
    tick(300);
    t.step('turn-1');
    tick(500);
    t.words('turn-1');
    t.words('turn-1');
    tick(2_000);
    t.end('turn-1', 'completed');
    await Promise.resolve();
    const root = spans().find((span) => span.name === 'meow.turn');
    expect(root).toMatchObject({
      traceId: traceIdOf('turn-1'),
      spanId: spanIdOf('turn-1', 'meow.turn'),
      start: T0,
      end: T0 + 4_000,
      attributes: {
        'session.id': 'session-1',
        'meow.conversation.id': 'c1',
        'meow.harness': 'claude-code',
        'meow.turn.end': 'completed',
        'meow.turn.cold': true,
        'meow.turn.handed_ms': 1_200,
        'meow.turn.first_step_ms': 1_500,
        'meow.turn.first_words_ms': 2_000,
      },
      events: [
        { name: 'first step', at: T0 + 1_500 },
        { name: 'first words', at: T0 + 2_000 },
      ],
    });
    expect(spans().find((span) => span.name === 'meow.hand over')).toMatchObject({
      parentSpanId: root?.spanId,
      start: T0,
      end: T0 + 1_200,
    });
  });

  it('places what Claude Code took inside it after the hand over', async () => {
    const { t, spans } = timings();
    t.start('turn-1', 'c1', T0, false);
    t.handed('turn-1');
    t.harness('turn-1', {
      request: 450,
      requestParts: [
        { name: 'input_hooks', ms: 210 },
        { name: 'system_prompt', ms: 90 },
      ],
      firstToken: 1_900,
      thought: 1_200,
      requests: 2,
      stepsBefore: ['mcp__screen__frame_add'],
      slowestStep: { name: 'mcp__screen__frame_add', ms: 640 },
      cache: { read: 31_200, written: 400, fresh: 12 },
      model: 'claude-opus-5-5',
      effort: 'high',
    });
    t.end('turn-1', 'completed');
    await Promise.resolve();
    expect(spans().find((span) => span.name === 'claude_code.prepare')).toMatchObject({
      start: T0,
      end: T0 + 450,
      attributes: { 'claude_code.prepare.input_hooks_ms': 210, 'claude_code.prepare.system_prompt_ms': 90 },
    });
    expect(spans().find((span) => span.name === 'model.first token')).toMatchObject({
      start: T0 + 450,
      end: T0 + 1_900,
    });
    expect(spans().find((span) => span.name === 'meow.turn')?.attributes).toMatchObject({
      'meow.model.first_token_ms': 1_900,
      'meow.model.thought_ms': 1_200,
      'meow.model.requests_before_words': 2,
      'meow.steps_before_words': ['mcp__screen__frame_add'],
      'meow.slowest_step.ms': 640,
      'gen_ai.usage.cache_read_input_tokens': 31_200,
      'gen_ai.request.model': 'claude-opus-5-5',
      'meow.model.effort': 'high',
    });
  });

  it("puts the panel's part of a voice turn in the turn's trace, placed by when its words arrived", async () => {
    const { t, spans } = timings();
    t.start('turn-1', 'c1', T0, false);
    t.end('turn-1', 'completed');
    t.panel({
      turnId: 'turn-1',
      closed: 700,
      sent: 40,
      firstWords: 1_500,
      complete: false,
    });
    await Promise.resolve();
    const closed = T0 - 40;
    const voice = spans().find((span) => span.name === 'meow.voice');
    expect(voice).toMatchObject({
      traceId: traceIdOf('turn-1'),
      parentSpanId: spanIdOf('turn-1', 'meow.turn'),
      start: closed - 700,
      end: closed + 1_500,
      attributes: { 'meow.voice.complete': false, 'meow.voice.closed_ms': 700 },
    });
    expect(spans().find((span) => span.name === 'meow.voice.end of turn')).toMatchObject({
      parentSpanId: voice?.spanId,
      start: closed - 700,
      end: closed,
    });
    expect(spans().map((span) => span.name)).not.toContain('meow.voice.reading');
  });

  it('sends nothing while no collector is set, nor for a turn it does not know', async () => {
    const off = timings(false);
    off.t.start('turn-1', 'c1', T0, false);
    off.t.end('turn-1', 'completed');
    off.t.panel({ turnId: 'turn-1', sent: 10 });
    expect(off.t.on).toBe(false);
    const on = timings();
    on.t.panel({ turnId: 'unknown', sent: 10 });
    await Promise.resolve();
    expect(off.sent).toEqual([]);
    expect(on.sent).toEqual([]);
    expect(on.lines()).toEqual([]);
  });

  it('logs one line per typed turn, from its arrival to the end of its first MCP call, collector or not', () => {
    const { t, tick, lines } = timings(false);
    t.start('turn-1', 'c1', T0 - 5, true);
    tick(200);
    t.handed('turn-1');
    t.harness('turn-1', {
      request: 300,
      firstToken: 1_200,
      requests: 1,
      stepsBefore: ['ToolSearch', 'mcp__mac__launch_app'],
      firstCall: { name: 'mcp__mac__launch_app', start: 2_000, decided: 2_050, done: 2_400 },
      model: 'claude-opus-5-5',
    });
    t.end('turn-1', 'completed');
    t.end('turn-1', 'completed');
    expect(lines()).toEqual([
      {
        kind: 'turn',
        at: new Date(T0 + 200).toISOString(),
        turn: 'turn-1',
        end: 'completed',
        spoken: false,
        cold: true,
        ms: { queue: 5, handOver: 200, prepare: 300, firstToken: 900, writeCall: 800, control: 50, run: 350 },
        tool: 'mcp__mac__launch_app',
        stepsBefore: ['ToolSearch', 'mcp__mac__launch_app'],
        requests: 1,
        model: 'claude-opus-5-5',
      },
    ]);
  });

  it("waits for the panel's part of a spoken turn and logs it before the server's", () => {
    const { t, tick, lines } = timings(false);
    t.start('turn-1', 'c1', T0, false, true);
    tick(150);
    t.handed('turn-1');
    t.end('turn-1', 'completed');
    expect(lines()).toEqual([]);
    t.panel({ turnId: 'turn-1', closed: 900, waited: 800, transcribed: 120, checked: 30, sent: 260 });
    t.panel({ turnId: 'turn-1', closed: 900, waited: 800, transcribed: 120, checked: 30, sent: 260 });
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({
      spoken: true,
      waited: 800,
      ms: { endOfTurn: 780, transcribe: 120, check: 30, reach: 110, queue: 0, handOver: 150 },
    });
  });

  it('logs a voice command the panel ran itself', () => {
    const { t, lines } = timings(false);
    t.panel({ command: true, closed: 1_000, waited: 820, transcribed: 140.4, checked: 310, ran: 45 });
    expect(lines()).toEqual([
      {
        kind: 'command',
        at: new Date(T0).toISOString(),
        waited: 820,
        ms: { endOfTurn: 860, transcribe: 140, check: 310, run: 45 },
      },
    ]);
  });

  it('takes only numbers from the panel', () => {
    expect(panelTimingBody.safeParse({ turnId: 't', sent: 10 }).success).toBe(true);
    expect(panelTimingBody.safeParse({ turnId: 't', text: 'こんにちは' }).success).toBe(false);
    expect(panelTimingBody.safeParse({ turnId: 't', sent: -1 }).success).toBe(false);
    expect(panelTimingBody.safeParse({ command: true, checked: 300, ran: 40 }).success).toBe(true);
    expect(panelTimingBody.safeParse({ command: true, checked: 300, ran: 40, said: '送信' }).success).toBe(false);
  });
});
