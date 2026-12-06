import { describe, expect, it } from 'vitest';

import type { Conversations } from '../../wrapper/conversations.ts';
import type { TurnFrom } from '../../wrapper/events.ts';
import { VisualBridge } from '../../wrapper/visuals.ts';

function fake(titles: Map<string, string>) {
  const reports: { from: TurnFrom; text: string; wanted: boolean }[] = [];
  const conversations = {
    visualTitle: (_conversation: string, visualId: string) => titles.get(visualId) ?? null,
    report: async (_conversation: string, from: TurnFrom, text: string, wanted: () => boolean) => {
      reports.push({ from, text, wanted: wanted() });
      return true;
    },
  } as unknown as Conversations;
  return { bridge: new VisualBridge(conversations, 1_000, 5), reports };
}

const settle = () => new Promise((done) => setTimeout(done, 20));

describe("a visual's errors", () => {
  it('tells Jarvis once per drawing, with every error that came in the meantime', async () => {
    const { bridge, reports } = fake(new Map([['v-0000000a', 'Cloudflare']]));
    bridge.failed('c1', 'v-0000000a', ['render is not defined (line 12)']);
    bridge.failed('c1', 'v-0000000a', [
      'fetch GET https://api.cloudflare.com/x: HTTP 403',
      'render is not defined (line 12)',
    ]);
    await settle();
    bridge.failed('c1', 'v-0000000a', ['later']);
    await settle();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.from).toEqual({ visual: 'v-0000000a' });
    expect(reports[0]?.wanted).toBe(true);
    expect(reports[0]?.text).toContain('"Cloudflare"');
    expect(reports[0]?.text).toContain('HTTP 403');
    expect(reports[0]?.text).toContain('update_visual');
    expect(bridge.errorsOf('c1', 'v-0000000a')).toEqual([
      'render is not defined (line 12)',
      'fetch GET https://api.cloudflare.com/x: HTTP 403',
      'later',
    ]);
  });

  it('tells again after a redraw, at most three times for one visual', async () => {
    const { bridge, reports } = fake(new Map([['v-0000000a', 'x']]));
    for (let draw = 0; draw < 5; draw += 1) {
      bridge.forget('c1', 'v-0000000a');
      bridge.failed('c1', 'v-0000000a', [`error ${draw}`]);
      await settle();
    }
    expect(reports.map(({ text }) => text.match(/error \d/)?.[0])).toEqual(['error 0', 'error 1', 'error 2']);
    expect(bridge.errorsOf('c1', 'v-0000000a')).toEqual(['error 4']);
  });

  it('says nothing about a visual that was closed before it could tell', async () => {
    const titles = new Map([['v-0000000a', 'x']]);
    const { bridge, reports } = fake(titles);
    bridge.failed('c1', 'v-0000000a', ['boom']);
    bridge.forget('c1', 'v-0000000a');
    titles.delete('v-0000000a');
    await settle();
    expect(reports).toEqual([]);
    expect(bridge.errorsOf('c1', 'v-0000000a')).toEqual([]);
  });
});
