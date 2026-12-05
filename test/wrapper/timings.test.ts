import { describe, expect, it } from 'vitest';

import { spanIdOf, traceIdOf } from '../../wrapper/telemetry.ts';
import { panelTimingBody, TurnTimings } from '../../wrapper/timings.ts';
import { collector } from './helpers.ts';

const T0 = 1_800_000_000_000;

function timings(on = true) {
  const sink = collector();
  let clock = T0;
  const t = new TurnTimings({ traces: on ? sink.traces : null, harness: 'claude-code', now: () => clock });
  return {
    t,
    ...sink,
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
    const root = spans().find((span) => span.name === 'jarvis.turn');
    expect(root).toMatchObject({
      traceId: traceIdOf('turn-1'),
      spanId: spanIdOf('turn-1', 'jarvis.turn'),
      start: T0,
      end: T0 + 4_000,
      attributes: {
        'session.id': 'session-1',
        'jarvis.conversation.id': 'c1',
        'jarvis.harness': 'claude-code',
        'jarvis.turn.end': 'completed',
        'jarvis.turn.cold': true,
        'jarvis.turn.handed_ms': 1_200,
        'jarvis.turn.first_step_ms': 1_500,
        'jarvis.turn.first_words_ms': 2_000,
      },
      events: [
        { name: 'first step', at: T0 + 1_500 },
        { name: 'first words', at: T0 + 2_000 },
      ],
    });
    expect(spans().find((span) => span.name === 'jarvis.hand over')).toMatchObject({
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
      stepsBefore: ['mcp__jarvis__show_ui'],
      slowestStep: { name: 'mcp__jarvis__show_ui', ms: 640 },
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
    expect(spans().find((span) => span.name === 'jarvis.turn')?.attributes).toMatchObject({
      'jarvis.model.first_token_ms': 1_900,
      'jarvis.model.thought_ms': 1_200,
      'jarvis.model.requests_before_words': 2,
      'jarvis.steps_before_words': ['mcp__jarvis__show_ui'],
      'jarvis.slowest_step.ms': 640,
      'gen_ai.usage.cache_read_input_tokens': 31_200,
      'gen_ai.request.model': 'claude-opus-5-5',
      'jarvis.model.effort': 'high',
    });
  });

  it("puts the panel's part of a voice turn in the turn's trace, placed by when its words arrived", async () => {
    const { t, spans } = timings();
    t.start('turn-1', 'c1', T0, false);
    t.end('turn-1', 'completed');
    // Sent after the turn ended: still placed beside it.
    t.panel({
      turnId: 'turn-1',
      closed: 700,
      sent: 40,
      firstWords: 1_500,
      firstSentence: 1_600,
      firstSound: 2_100,
      reading: 400,
      complete: false,
    });
    await Promise.resolve();
    const closed = T0 - 40;
    const voice = spans().find((span) => span.name === 'jarvis.voice');
    expect(voice).toMatchObject({
      traceId: traceIdOf('turn-1'),
      parentSpanId: spanIdOf('turn-1', 'jarvis.turn'),
      start: closed - 700,
      end: closed + 2_100,
      attributes: { 'jarvis.voice.complete': false, 'jarvis.voice.closed_ms': 700 },
    });
    expect(spans().find((span) => span.name === 'jarvis.voice.end of turn')).toMatchObject({
      parentSpanId: voice?.spanId,
      start: closed - 700,
      end: closed,
    });
    expect(spans().find((span) => span.name === 'jarvis.voice.reading')).toMatchObject({
      start: closed + 1_700,
      end: closed + 2_100,
    });
  });

  it('measures and sends nothing while no collector is set, nor for a turn it does not know', async () => {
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
  });

  it('takes only numbers from the panel', () => {
    expect(panelTimingBody.safeParse({ turnId: 't', sent: 10 }).success).toBe(true);
    expect(panelTimingBody.safeParse({ turnId: 't', text: 'こんにちは' }).success).toBe(false);
    expect(panelTimingBody.safeParse({ turnId: 't', sent: -1 }).success).toBe(false);
  });
});
