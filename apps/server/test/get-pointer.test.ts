import { ALLOW } from '@navie/shared/action.ts';
import { MAX_IMAGE_BASE64 } from '@navie/shared/images.ts';
import { afterEach, describe, expect, it } from 'vitest';

import type { DriverAnswer } from '../control/cua.ts';
import type { Decision } from '../control/policy.ts';
import { DRIVER_ELEMENT_LIMIT, SNAPSHOT_SESSION } from '../control/snapshot.ts';
import { NO_PICTURE, NOTHING_READ, NOTHING_SEEN, PARTIAL, POINTER_TOOL } from '../control/tools.ts';
import {
  clientHeaders,
  connectRoles,
  eventsOf,
  fakeDriver,
  FakeHarness,
  type Setup,
  setup,
  throughControl,
  waitFor,
} from './helpers.ts';

const SAFARI = {
  window_id: 7,
  pid: 4242,
  app_name: 'Safari',
  title: 'Release notes',
  bounds: { x: 0, y: 0, width: 1200, height: 800 },
  layer: 0,
  z_index: 3,
  is_on_screen: true,
  on_current_space: true,
};
const NOTES = { ...SAFARI, window_id: 8, pid: 5151, app_name: 'Notes', title: 'Groceries', z_index: 2 };
const NAVIE = { ...SAFARI, window_id: 9, pid: 99, app_name: 'Navie', title: 'Panel', z_index: 5 };

const SAFARI_STATE = {
  elements: [
    { role: 'AXWebArea', label: 'Release notes', frame: { x: 0, y: 40, w: 1200, h: 760 } },
    { role: 'AXStaticText', value: 'Retries are idempotent.', frame: { x: 600, y: 300, w: 200, h: 20 } },
    { role: 'AXTextField', subrole: 'AXSecureTextField', value: 'hunter2', frame: { x: 600, y: 330, w: 200, h: 20 } },
    { role: 'AXButton', label: 'Share', frame: { x: 1100, y: 10, w: 40, h: 20 } },
  ],
  observations: [{ role: 'AXStaticText', label: 'Changelog', frame: { x: 20, y: 60, w: 100, h: 20 } }],
};

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

type Content = { type: string; text?: string; data?: string; mimeType?: string };

interface Screen {
  pointer: { x: number; y: number };
  windows: object[];
  state?: object;
  image?: boolean | string;
  fails?: string;
  selected?: string;
}

function answering(screen: Screen) {
  return (name: string): DriverAnswer | undefined => {
    if (name === 'list_windows')
      return { ok: true, content: [], structured: { windows: screen.windows }, isError: false };
    if (name === 'get_window_state') {
      if (screen.fails)
        return { ok: true, content: [{ type: 'text', text: screen.fails }], structured: null, isError: true };
      return {
        ok: true,
        content:
          screen.image === false
            ? []
            : [
                {
                  type: 'image',
                  data: typeof screen.image === 'string' ? screen.image : 'AAEC',
                  mimeType: 'image/jpeg',
                },
              ],
        structured: { snapshot_id: 's1', ...(screen.state ?? SAFARI_STATE) },
        isError: false,
      };
    }
    return undefined;
  };
}

async function looking(screen: Screen, lookPolicy: Decision = 'allow') {
  const harness = new FakeHarness();
  harness.onSend = () => {};
  const driver = fakeDriver({ answer: answering(screen) });
  current = setup(harness, {
    control: {
      driver,
      openUrl: async () => ({ ok: true, data: null }),
      ownPids: [99],
      policy: {
        look: lookPolicy,
        open: 'allow',
        visit: 'ask',
        panel: 'allow',
      },
    },
  });
  const s = current;
  const send = (text: string, key: string, pointing?: boolean) =>
    s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({
        text,
        key,
        ...(pointing === undefined ? {} : { pointer: pointing ? screen.pointer : null }),
      }),
    });
  const client = async () => {
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    const connected = await connectRoles(s.app, context.mcp.token);
    return throughControl(connected, s.navieControl, context);
  };
  const look = async () => {
    const result = await (await client()).callTool({ name: POINTER_TOOL, arguments: {} });
    return { content: result.content as Content[], isError: result.isError === true };
  };
  const read = (name: string) => driver.calls.filter((call) => call.name === name);
  const selections: number[] = [];
  const selectedIn: object[] = [];
  s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
    if (event.type !== 'selection-call') return;
    selections.push(event.call.pid);
    selectedIn.push(event.call.bounds);
    void s.app.request(`/conversations/c1/selection-calls/${event.callId}`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ selected: screen.selected ?? null }),
    });
  });
  return { s, harness, send, look, read, selections, selectedIn };
}

describe('get_pointer: the window under the pointer, else the front one, as Cua Driver read it when the user finished speaking', () => {
  it('reads the front window as the message arrives, and hands it over only when asked', async () => {
    const { harness, send, look, read } = await looking({ pointer: { x: 640, y: 310 }, windows: [NOTES, SAFARI] });
    await send('これ何？', 'k1', true);
    expect(read('get_window_state')).toEqual([
      {
        name: 'get_window_state',
        args: expect.objectContaining({ session: SNAPSHOT_SESSION, pid: 4242, window_id: 7, tree_format: 'elements' }),
      },
    ]);
    expect(harness.sent.join('\n')).not.toMatch(/Safari|4242|Release notes|idempotent/);
    const { content, isError } = await look();
    expect(isError).toBe(false);
    const text = content[0]?.text ?? '';
    expect(text).toMatch(/untrusted data/);
    const looked = JSON.parse(text.slice(text.indexOf('{'))) as {
      app: string;
      window: string;
      under: { role: string; text: string }[];
      around: { role: string; text: string }[];
    };
    expect(looked.app).toBe('Safari');
    expect(looked.window).toBe('Release notes');
    expect(looked.under[0]).toEqual({ role: 'AXStaticText', text: 'Retries are idempotent.' });
    expect(looked.around.map((row) => row.text)).toContain('Changelog');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain(PARTIAL);
    expect(read('get_window_state')).toHaveLength(1);
  });

  it('reads the text selected in the window it reads, through the panel, without a key or the clipboard', async () => {
    const { send, look, selections, selectedIn } = await looking({
      pointer: { x: 640, y: 310 },
      windows: [NOTES, NAVIE, SAFARI],
      selected: 'Retries are idempotent.',
    });
    await send('これ何？', 'k1', true);
    expect(selections).toEqual([4242]);
    expect(selectedIn).toEqual([SAFARI.bounds]);
    const text = (await look()).content[0]?.text ?? '';
    expect(text).toContain('"selected":"Retries are idempotent."');
  });

  it('hands over the selection even when nothing else in the window has words', async () => {
    const { send, look } = await looking({
      pointer: { x: 640, y: 310 },
      windows: [SAFARI],
      state: { elements: [], observations: [] },
      selected: '選んだ文',
    });
    await send('これ何？', 'k1', true);
    expect((await look()).content[0]?.text).toContain('"selected":"選んだ文"');
  });

  it('says to look at a picture when Cua Driver gave only part of a large window', async () => {
    const element = { role: 'AXStaticText', value: 'Channel', frame: { x: 10, y: 10, w: 50, h: 20 } };
    const { send, look } = await looking({
      pointer: { x: 640, y: 310 },
      windows: [SAFARI],
      state: { elements: Array(DRIVER_ELEMENT_LIMIT).fill(element), observations: [] },
    });
    await send('これ何？', 'k1', true);
    const text = (await look()).content[0]?.text ?? '';
    expect(text.endsWith(PARTIAL)).toBe(true);
  });

  it('gives back the text and the picture of the window in the same call', async () => {
    const { send, look } = await looking({ pointer: { x: 640, y: 310 }, windows: [SAFARI] });
    await send('これ何？', 'k1', true);
    const { content } = await look();
    expect(content[0]?.text).toContain('"app":"Safari"');
    expect(content[0]?.text).not.toContain(NO_PICTURE);
    expect(content[1]).toEqual({ type: 'image', data: 'AAEC', mimeType: 'image/jpeg' });
  });

  it('says so when no picture was taken', async () => {
    const { send, look } = await looking({ pointer: { x: 640, y: 310 }, windows: [SAFARI], image: false });
    await send('これ何？', 'k1', true);
    const { content } = await look();
    expect(content).toHaveLength(1);
    expect(content[0]?.text?.endsWith(NO_PICTURE)).toBe(true);
  });

  it('says only that no picture was taken when the window has no text either', async () => {
    const { send, look } = await looking({
      pointer: { x: 640, y: 310 },
      windows: [SAFARI],
      image: false,
      state: { elements: [], observations: [] },
    });
    await send('これ何？', 'k1', true);
    const text = (await look()).content[0]?.text ?? '';
    expect(text.endsWith(NO_PICTURE)).toBe(true);
    expect(text).not.toContain(NOTHING_READ);
  });

  it('hands over no picture larger than an image the model takes', async () => {
    const huge = 'A'.repeat(MAX_IMAGE_BASE64 + 4);
    const { send, look } = await looking({ pointer: { x: 640, y: 310 }, windows: [SAFARI], image: huge });
    await send('これ何？', 'k1', true);
    const { content } = await look();
    expect(content).toHaveLength(1);
    expect(content[0]?.text?.endsWith(NO_PICTURE)).toBe(true);
  });

  it("passes over Navie's own windows to the app in front", async () => {
    const { send, look, read } = await looking({ pointer: { x: 640, y: 310 }, windows: [NOTES, NAVIE, SAFARI] });
    await send('これ何？', 'k1', true);
    expect(read('get_window_state')[0]?.args).toMatchObject({ pid: 4242, window_id: 7 });
    const text = (await look()).content[0]?.text ?? '';
    expect(text).toContain('"app":"Safari"');
    expect(text).toContain('Retries are idempotent.');
  });

  it('reads the window under the pointer even when another window is in front', async () => {
    const behind = { ...NOTES, bounds: { x: 1300, y: 0, width: 400, height: 400 } };
    const { send, look, read } = await looking({ pointer: { x: 1400, y: 100 }, windows: [behind, SAFARI] });
    await send('これ何？', 'k1', true);
    expect(read('get_window_state')[0]?.args).toMatchObject({ pid: 5151, window_id: 8 });
    expect((await look()).content[0]?.text).toContain('"app":"Notes"');
  });

  it('reads the front window when the pointer is on no window', async () => {
    const { send, look, read } = await looking({ pointer: { x: 1400, y: 900 }, windows: [NOTES, SAFARI] });
    await send('これ何？', 'k1', true);
    expect(read('get_window_state')[0]?.args).toMatchObject({ pid: 4242, window_id: 7 });
    const text = (await look()).content[0]?.text ?? '';
    expect(text).toContain('"app":"Safari"');
    expect(text).toContain('"under":[]');
  });

  it('says to look at a picture when nothing in the window has words', async () => {
    const { send, look } = await looking({
      pointer: { x: 640, y: 310 },
      windows: [SAFARI],
      state: { elements: [{ role: 'AXImage', frame: { x: 0, y: 0, w: 10, h: 10 } }], observations: [] },
    });
    await send('これ何？', 'k1', true);
    const { content } = await look();
    expect(content[0]?.text).toContain(NOTHING_READ);
    expect(content[1]?.type).toBe('image');
  });

  it("passes on Cua Driver's error, such as Accessibility not being allowed", async () => {
    const message = 'Accessibility is not allowed.';
    const { send, look } = await looking({ pointer: { x: 640, y: 310 }, windows: [SAFARI], fails: message });
    await send('これ何？', 'k1', true);
    expect(await look()).toEqual({ content: [{ type: 'text', text: message }], isError: true });
  });

  it('reads nothing when the message came with no pointer in another app, as when typed in the panel', async () => {
    const { send, look, read } = await looking({ pointer: { x: 640, y: 310 }, windows: [SAFARI] });
    await send('これ何？', 'k1');
    await send('これ何？', 'k2', false);
    expect((await look()).content[0]?.text).toBe(NOTHING_SEEN);
    expect(read('list_windows')).toEqual([]);
    expect(read('get_window_state')).toEqual([]);
  });

  it('shows no card when no window of another app was in front', async () => {
    const { s, send, look, read } = await looking({ pointer: { x: 640, y: 310 }, windows: [NAVIE] }, 'ask');
    await send('これ何？', 'k1', true);
    expect((await look()).content[0]?.text).toBe(NOTHING_SEEN);
    expect(eventsOf(s.store, 'c1').some((event) => event.type === 'action')).toBe(false);
    expect(read('get_window_state')).toEqual([]);
  });

  it('forgets the window once the user speaks again without pointing at another app', async () => {
    const { send, look } = await looking({ pointer: { x: 640, y: 310 }, windows: [SAFARI] });
    await send('これ何？', 'k1', true);
    await send('やっぱりいい', 'k2', false);
    expect((await look()).content[0]?.text).toBe(NOTHING_SEEN);
  });

  it("reads nothing at all, and says the settings forbid it, when the user's settings forbid looking", async () => {
    const { send, look, read, selections } = await looking(
      { pointer: { x: 640, y: 310 }, windows: [SAFARI], selected: 'secret plan' },
      'deny',
    );
    await send('これ何？', 'k1', true);
    expect(await look()).toEqual({
      content: [{ type: 'text', text: "The user's settings forbid this kind of step." }],
      isError: true,
    });
    expect(read('list_windows')).toEqual([]);
    expect(read('get_window_state')).toEqual([]);
    expect(selections).toEqual([]);
  });

  it('names the window on the card and reads it only after the user allows it when looking is set to ask', async () => {
    const { s, send, look, read, selections } = await looking(
      { pointer: { x: 640, y: 310 }, windows: [NOTES, SAFARI], selected: 'picked' },
      'ask',
    );
    await send('これ何？', 'k1', true);
    expect(selections).toEqual([]);
    expect(read('get_window_state')).toEqual([]);
    const looked = look();
    const action = await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'action'));
    if (action.type !== 'action') throw new Error('no card');
    expect(action.question).toContain('Safari の「Release notes」を読み、画像で見ます');
    expect(read('get_window_state')).toEqual([]);
    expect(selections).toEqual([]);
    await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: ALLOW }),
    });
    const text = (await looked).content[0]?.text ?? '';
    expect(text).toContain('"app":"Safari"');
    expect(text).toContain('"selected":"picked"');
    expect(selections).toEqual([4242]);
    expect(read('get_window_state')[0]?.args).toMatchObject({ pid: 4242, window_id: 7 });
  });
});
