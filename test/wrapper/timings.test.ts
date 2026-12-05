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
