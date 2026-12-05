import { describe, expect, it } from 'vitest';

import { panelTimingBody, TurnTimings } from '../../wrapper/timings.ts';

function timings(on = true) {
  const lines: string[] = [];
  let clock = 0;
  const t = new TurnTimings({ on: () => on, log: (line) => lines.push(line), now: () => clock });
  return {
    t,
    lines,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe('turn timings', () => {
  it('logs one line per turn, part by part, with only numbers', () => {
    const { t, lines, tick } = timings();
    t.start('turn-12345678', 0, true);
    tick(1_200);
    t.handed('turn-12345678');
    tick(300);
    t.step('turn-12345678');
    tick(500);
    t.words('turn-12345678');
    t.words('turn-12345678');
    tick(2_000);
    t.end('turn-12345678', 'completed');
    expect(lines).toEqual([
      '[jarvis] timing turn-123: waited 0ms in line, handed over at 1.20s (Claude Code was not running and started for it), first step at 1.50s, first words at 2.00s, completed at 4.00s',
    ]);
  });

  it('logs what the panel measured', () => {
    const { t, lines } = timings();
    t.panel({ turnId: 'turn-abc', closed: 700, sent: 40, firstWords: 1_500, firstSound: 2_100, reading: 400 });
    expect(lines).toEqual([
      "[jarvis] timing turn-abc (voice, from the turn closing): the turn closed 700ms after the owner's last sound, its words reached Jarvis at 40ms, first words back at 1.50s, first sound at 2.10s, reading that piece took 400ms",
    ]);
  });

  it('adds what Claude Code took inside it to the turn line', () => {
    const { t, lines, tick } = timings();
    t.start('turn-12345678', 0, false);
    t.handed('turn-12345678');
    t.harness('turn-12345678', {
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
    tick(3_000);
    t.end('turn-12345678', 'completed');
    expect(lines).toEqual([
      '[jarvis] timing turn-123: waited 0ms in line, handed over at 0ms, no step, no words, completed at 3.00s; inside Claude Code (from taking the words): request sent at 450ms (input_hooks 210ms, system_prompt 90ms), first token at 1.90s, thought 1.20s before the words, 2 model requests to the words, steps before the words: mcp__jarvis__show_ui, slowest step mcp__jarvis__show_ui 640ms, cache 31.2k read, 400 written, 12 uncached, model claude-opus-5-5 (effort high)',
    ]);
  });

  it('says what closed a voice turn', () => {
    const { t, lines } = timings();
    t.panel({ turnId: 'turn-a', closed: 3_100, complete: false });
    t.panel({ turnId: 'turn-b', closed: 900, complete: true });
    expect(lines).toEqual([
      "[jarvis] timing turn-a (voice, from the turn closing): the turn closed 3.10s after the owner's last sound (silence ended it: Smart Turn was not sure)",
      "[jarvis] timing turn-b (voice, from the turn closing): the turn closed 900ms after the owner's last sound (Smart Turn was sure)",
    ]);
  });

  it('logs nothing outside debug mode', () => {
    const { t, lines } = timings(false);
    t.start('turn-1', 0, false);
    t.end('turn-1', 'completed');
    t.panel({ turnId: 'turn-1', sent: 10 });
    expect(lines).toEqual([]);
  });

  it('takes only numbers from the panel', () => {
    expect(panelTimingBody.safeParse({ turnId: 't', sent: 10 }).success).toBe(true);
    expect(panelTimingBody.safeParse({ turnId: 't', text: 'こんにちは' }).success).toBe(false);
    expect(panelTimingBody.safeParse({ turnId: 't', sent: -1 }).success).toBe(false);
  });
});
