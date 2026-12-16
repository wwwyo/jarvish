import { describe, expect, it } from 'vitest';

import { TurnClock } from '../claude-code/turn-clock.ts';

describe("a turn's clock in Claude Code", () => {
  it('times the first MCP call from its start through the control to its end, past built-in steps', () => {
    let clock = 1_000;
    const turn = new TurnClock(() => clock);
    clock += 900;
    turn.answer('claude-opus-5-5', undefined);
    turn.stepStart('search', 'ToolSearch');
    clock += 100;
    turn.stepEnd('search');
    turn.stepStart('launch', 'mcp__mac__launch_app');
    clock += 40;
    turn.decided('launch');
    clock += 300;
    turn.stepStart('look', 'mcp__screen__screen_look');
    turn.decided('look');
    turn.stepEnd('launch');
    clock += 500;
    turn.stepEnd('look');
    expect(turn.report({ ttft_ms: 900 })).toMatchObject({
      firstToken: 900,
      stepsBefore: ['ToolSearch', 'mcp__mac__launch_app', 'mcp__screen__screen_look'],
      firstCall: { name: 'mcp__mac__launch_app', start: 1_000, decided: 1_040, done: 1_340 },
    });
  });
});
