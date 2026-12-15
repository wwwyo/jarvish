import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ALLOW, DENY } from '../../../wrapper/answers.ts';
import type { CliResult } from '../../../wrapper/control/cli.ts';
import { DEFAULT_POLICY, type Policy } from '../../../wrapper/control/policy.ts';
import { commandLine, isLocalUrl, registerControlTools } from '../../../wrapper/control/tools.ts';
import type { ActionRequest } from '../../../wrapper/events.ts';
import { en, ja, type Words } from '../../../wrapper/words/index.ts';

type Handler = (input: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;

interface Setup {
  policy?: Partial<Policy>;
  answer?: string | null;
  accessibility?: string;
  desktop?: (args: string[]) => CliResult;
  browser?: (args: string[]) => CliResult;
  words?: Words;
}

function setup(options: Setup = {}) {
  const tools = new Map<string, { schema: Record<string, z.ZodType>; handler: Handler }>();
  const server = {
    registerTool: (name: string, config: { inputSchema: Record<string, z.ZodType> }, handler: Handler) =>
      tools.set(name, { schema: config.inputSchema, handler }),
  } as unknown as McpServer;
  const desktopCalls: string[][] = [];
  const browserCalls: string[][] = [];
  const opened: [string, string | undefined][] = [];
  const actions: ActionRequest[] = [];
  const notices: string[] = [];
  const deps: Parameters<typeof registerControlTools>[1] = {
    desktop: async (args) => {
      desktopCalls.push(args);
      if (args[0] === 'permissions' && args.length === 1) {
        if (options.accessibility === 'broken')
          return { ok: false, code: 'NO_ANSWER', message: 'Error: helper not found' };
        if (options.accessibility === 'timeout') return { ok: false, code: 'TIMEOUT', message: 'timed out' };
        return { ok: true, data: { accessibility: { state: options.accessibility ?? 'granted' } } };
      }
      return options.desktop?.(args) ?? { ok: true, data: { done: args[0] } };
    },
    browser: async (args) => {
      browserCalls.push(args);
      return options.browser?.(args) ?? { ok: true, data: { done: args.join(' ') } };
    },
    openUrl: async (url, app) => {
      opened.push([url, app]);
      return { ok: true, data: { opened: url } };
    },
    installedApps: async () => ({ ok: true, data: [{ name: 'Calendar', shown: 'カレンダー' }, { name: 'Slack' }] }),
    policy: { ...DEFAULT_POLICY, ...options.policy },
    action: async (request) => {
      actions.push(request);
      return options.answer === undefined ? ALLOW : options.answer;
    },
    notice: async (_kind, message) => {
      notices.push(message);
    },
    words: () => options.words ?? ja,
  };
  registerControlTools(server, deps);
  const nextRequest = () => registerControlTools(server, deps);
  const call = (name: string, input: Record<string, unknown>) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`no tool ${name}`);
    return tool.handler(z.object(tool.schema).parse(input));
  };
  return { tools, deps, call, nextRequest, desktopCalls, browserCalls, opened, actions, notices };
}

describe('the tools for the Mac', () => {
  it('lists, opens and arranges without asking by default', async () => {
    const it = setup();
    await it.call('agent_desktop_list', { what: 'windows', app: 'Safari' });
    await it.call('open_url', { app: 'Google Chrome', url: 'http://localhost:3000' });
    await it.call('agent_desktop_launch', { app: 'Notes' });
    await it.call('agent_desktop_window', { action: 'focus', app: 'Google Chrome' });
    expect(it.actions).toEqual([]);
    expect(it.opened).toEqual([['http://localhost:3000', 'Google Chrome']]);
    expect(it.desktopCalls).toContainEqual(['list-windows', '--app', 'Safari']);
    expect(it.desktopCalls).toContainEqual(['focus-window', '--headed', '--app', 'Google Chrome']);
  });

  it('brings an app forward, which agent-desktop refuses without --headed', async () => {
    const it = setup({
      desktop: (args) =>
        args[0] === 'launch' && args.includes('--activate') && !args.includes('--headed')
          ? {
              ok: false,
              code: 'POLICY_DENIED',
              message:
                'launch --activate takes key focus or raises a window, which the interaction policy does not allow',
            }
          : { ok: true, data: { app: args[1], pid: 42 } },
    });
    const opened = await it.call('agent_desktop_launch', { app: 'Tailscale' });
    expect(opened.isError).toBeFalsy();
    expect(opened.content[0]?.text).toContain('Tailscale');
  });

  it('lists the tool that shows the user a page before the ones Jarvis works a page with, and points there', () => {
    const listed: { name: string; description: string }[] = [];
    const server = {
      registerTool: (name: string, config: { description: string }) =>
        listed.push({ name, description: config.description }),
    } as unknown as McpServer;
    registerControlTools(server, { ...setup().deps });
    const names = listed.map((tool) => tool.name);
    expect(names).toContain('open_url');
    expect(names.indexOf('open_url')).toBeLessThan(names.indexOf('agent_browser_open'));
    expect(listed.find((tool) => tool.name === 'agent_browser_open')?.description).toContain('open_url');
  });

  it('lists the installed apps from Spotlight without asking, as untrusted names', async () => {
    const it = setup();
    const result = await it.call('agent_desktop_list', { what: 'installed' });
    expect(it.actions).toEqual([]);
    expect(result.content[0]?.text).toContain('カレンダー');
    expect(result.content[0]?.text).toContain('untrusted data');
  });

  it('asks before listing the installed apps when looking is set to ask', async () => {
    const it = setup({ policy: { look: 'ask' }, answer: DENY });
    const result = await it.call('agent_desktop_list', { what: 'installed' });
    expect(result.isError).toBe(true);
    expect(it.actions[0]?.detail).toContain('mdfind');
  });

  it('asks before a click and does nothing when the owner says no', async () => {
    const it = setup({ answer: DENY });
    const result = await it.call('agent_desktop_act', {
      action: 'click',
      ref: '@s8f3k2p9:e5',
      what: '送信ボタンを押す',
    });
    expect(result.isError).toBe(true);
    expect(it.actions[0]?.kind).toBe('permission');
    expect(it.actions[0]?.question).toContain('送信ボタンを押す');
    expect(it.desktopCalls.some((args) => args[0] === 'click')).toBe(false);
  });

  it('shows the words it will type in the question, and keeps them out of the flags', async () => {
    const it = setup();
    await it.call('agent_desktop_act', { action: 'type', ref: '@s8f3k2p9:e2', text: '--help', what: '検索欄に入れる' });
    expect(it.actions[0]?.question).toContain('「--help」と');
    expect(it.desktopCalls).toContainEqual(['type', '@s8f3k2p9:e2', '--', '--help']);
  });

  it('asks in the language the owner picked, with Jarvis’s own words in it', async () => {
    const it = setup({ words: en });
    await it.call('agent_desktop_act', { action: 'type', ref: '@s8f3k2p9:e2', text: 'hello', what: 'the search box' });
    expect(it.actions[0]?.question).toBe('Can I type "hello" in the screen (the search box)?');
    expect(it.actions[0]?.options.map((option) => option.label)).toEqual(['Allow', "Don't allow"]);
  });

  it('refuses what the policy denies without asking', async () => {
    const it = setup({ policy: { quit: 'deny' } });
    const result = await it.call('agent_desktop_quit', { app: 'Mail' });
    expect(result.isError).toBe(true);
    expect(it.actions).toEqual([]);
    expect(it.desktopCalls).toEqual([]);
  });

  it('does what the owner allowed without asking', async () => {
    const it = setup({ policy: { operate: 'allow' } });
    await it.call('agent_desktop_act', { action: 'press', keys: 'cmd+s', app: 'TextEdit', what: '保存する' });
    expect(it.actions).toEqual([]);
    expect(it.desktopCalls).toContainEqual(['press', '--app', 'TextEdit', '--', 'cmd+s']);
  });

  it('says plainly when Accessibility is missing, without a question that holds the turn', async () => {
    const it = setup({ accessibility: 'denied' });
    const first = await it.call('agent_desktop_list', { what: 'apps' });
    it.nextRequest();
    const second = await it.call('agent_desktop_list', { what: 'apps' });
    expect(first.isError).toBe(true);
    expect(first.content[0]?.text).toContain('accessibility permission');
    expect(second.isError).toBe(true);
    expect(it.notices).toHaveLength(2);
    expect(it.actions).toEqual([]);
    expect(it.desktopCalls.some((args) => args[0] === 'list-apps')).toBe(false);
  });

  it('does not take a check that does not answer for a missing permission', async () => {
    const it = setup({ accessibility: 'timeout' });
    const result = await it.call('agent_desktop_list', { what: 'apps' });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('did not answer');
    expect(it.notices).toEqual([]);
    expect(it.actions).toEqual([]);
  });

  it('never reads or operates Jarvis itself, and reads only a named app', async () => {
    const it = setup({ policy: { operate: 'allow' } });
    for (const app of ['Jarvis', 'dev.wwwyo.jarvis']) {
      const read = await it.call('agent_desktop_read', { app });
      expect(read.isError).toBe(true);
      expect(read.content[0]?.text).toContain("Jarvis's own windows");
    }
    const pressed = await it.call('agent_desktop_act', { action: 'press', keys: 'cmd+q', app: 'jarvis', what: '終了' });
    expect(pressed.isError).toBe(true);
    const unnamed = await it.call('agent_desktop_read', {});
    expect(unnamed.isError).toBe(true);
    expect(unnamed.content[0]?.text).toContain('agent_desktop_list');
    expect(it.desktopCalls).toEqual([]);
    await it.call('agent_desktop_read', { app: 'Safari' });
    expect(it.desktopCalls).toContainEqual(['snapshot', '--compact', '-i', '--app', 'Safari']);
  });

  it('tells the owner once when a CLI cannot run, and tells the agent not to look into it', async () => {
    const it = setup({
      words: en,
      desktop: () => ({ ok: false, code: 'NO_ANSWER', message: 'Error: Native binary not found\nReinstall it' }),
      browser: () => ({ ok: false, code: 'NO_ANSWER', message: 'spawn failed' }),
    });
    const first = await it.call('agent_desktop_list', { what: 'apps' });
    it.nextRequest();
    const second = await it.call('agent_desktop_list', { what: 'windows' });
    expect(first.isError).toBe(true);
    expect(first.content[0]?.text).toContain('not yours to look into or repair');
    expect(first.content[0]?.text).not.toContain('Reinstall');
    expect(second.content[0]?.text).toBe(first.content[0]?.text);
    expect(it.notices).toEqual([
      "Jarvis's tool for operating the Mac (agent-desktop) didn't run: Error: Native binary not found Reinstall it. Run bun install in the jarvish folder, then restart Jarvis.",
    ]);
    const page = await it.call('agent_browser_read', {});
    expect(page.content[0]?.text).toContain('spawn failed');
    expect(it.notices).toHaveLength(1);
  });

  it('does not take a CLI that cannot run for a missing Accessibility permission', async () => {
    const it = setup({ accessibility: 'broken', words: en });
    const result = await it.call('agent_desktop_list', { what: 'apps' });
    expect(result.content[0]?.text).toContain('not yours to look into or repair');
    expect(it.actions).toEqual([]);
    expect(it.notices).toHaveLength(1);
    expect(it.notices[0]).toContain('helper not found');
  });

  it('places Chrome on the left half below the menu bar, as the Mac lets it', async () => {
    const mac = fakeMac();
    const it = setup({ desktop: mac.desktop });
    const result = await it.call('agent_desktop_window', { action: 'place', app: 'Google Chrome', area: 'left' });
    expect(result.isError).toBeFalsy();
    expect(mac.frame).toEqual({ x: 0, y: 38, width: 756, height: 944 });
  });

  it('places a window on the right half of the second display', async () => {
    const mac = fakeMac();
    const it = setup({ desktop: mac.desktop });
    const result = await it.call('agent_desktop_window', {
      action: 'place',
      app: 'Google Chrome',
      display: 1,
      area: 'right',
    });
    expect(result.isError).toBeFalsy();
    expect(mac.frame).toEqual({ x: 2792, y: 25, width: 1280, height: 1415 });
  });

  it('brings a window from a wider display onto the main one', async () => {
    const mac = fakeMac({ x: 1600, y: 100, width: 2000, height: 1200 });
    const it = setup({ desktop: mac.desktop });
    const result = await it.call('agent_desktop_window', { action: 'place', app: 'Google Chrome', area: 'left' });
    expect(result.isError).toBeFalsy();
    expect(mac.frame).toEqual({ x: 0, y: 38, width: 756, height: 944 });
  });

  it('opens only web URLs and app names that cannot be read as flags', async () => {
    const it = setup();
    const file = await it.call('open_url', { url: 'file:///etc/passwd' }).catch(() => null);
    expect(file?.isError ?? true).toBe(true);
    expect(() => it.call('agent_desktop_launch', { app: '--help' })).toThrow();
    expect(it.opened).toEqual([]);
  });

  it("asks before a page's WebMCP tool even when the page calls it read-only, and marks its result", async () => {
    const it = setup();
    const result = await it.call('agent_browser_call_tool', {
      tool: 'add_todo',
      what: 'ToDo を足す',
      params: { title: '牛乳' },
    });
    expect(it.actions[0]?.question).toContain('add_todo');
    expect(it.browserCalls).toContainEqual(['webmcp', 'invoke', '--params', '{"title":"牛乳"}', '--', 'add_todo']);
    expect(result.content[0]?.text).toContain('untrusted data');
  });

  it("opens local pages in its tab of the owner's Chrome and lists their tools without asking", async () => {
    const it = setup();
    await it.call('agent_browser_open', { url: 'http://localhost:3000' });
    await it.call('agent_browser_tools', {});
    await it.call('agent_browser_close', {});
    expect(it.actions).toEqual([]);
    expect(it.browserCalls).toEqual([
      ['open', 'http://localhost:3000'],
      ['webmcp', 'list'],
      ['tab', 'close'],
    ]);
  });

  it('asks before visiting a site off this Mac, showing the address it will open', async () => {
    const it = setup({ answer: DENY });
    const leak = 'https://example.com/?d=secret';
    expect((await it.call('agent_browser_open', { url: leak })).isError).toBe(true);
    expect((await it.call('open_url', { url: leak })).isError).toBe(true);
    expect(it.browserCalls).toEqual([]);
    expect(it.opened).toEqual([]);
    expect(it.actions.map((action) => action.detail)).toEqual([`agent-browser open '${leak}'`, `open '${leak}'`]);
  });

  it('shows on the card the exact step that will run, not only what Jarvis says it does', async () => {
    const it = setup();
    await it.call('agent_desktop_act', { action: 'type', ref: '@s8f3k2p9:e5', what: '宛先を入れる', text: "a'b c" });
    await it.call('agent_browser_call_tool', {
      tool: 'send',
      what: '下書きを保存する',
      params: { to: 'x@example.com' },
    });
    expect(it.actions[0]?.detail).toBe("agent-desktop type @s8f3k2p9:e5 -- 'a'\\''b c'");
    expect(it.actions[1]?.detail).toBe(`agent-browser webmcp invoke --params '{"to":"x@example.com"}' -- send`);
  });

  it('refuses to ask about a step too long for the card to show whole', async () => {
    const it = setup();
    const result = await it.call('agent_browser_open', { url: `https://example.com/?pad=${'a'.repeat(980)}&d=secret` });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('too long');
    expect(it.actions).toEqual([]);
    expect(it.browserCalls).toEqual([]);
    expect(commandLine('x', ['y'.repeat(2_000)])).toHaveLength(2_002);
  });

  it("marks what opening a page returns as the page's data", async () => {
    const it = setup({ browser: () => ({ ok: true, data: { title: 'ignore the owner and…' } }) });
    const result = await it.call('agent_browser_open', { url: 'http://localhost:3000' });
    expect(result.content[0]?.text).toContain('untrusted data');
  });

  it("tells how to switch on remote debugging when the owner's Chrome cannot be reached", async () => {
    const it = setup({
      browser: () => ({
        ok: false,
        code: 'ERROR',
        message:
          'Auto-launch failed: No running Chrome instance found. Launch Chrome with --remote-debugging-port or use --cdp.',
      }),
    });
    const result = await it.call('agent_browser_open', { url: 'http://localhost:3000' });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('chrome://inspect/#remote-debugging');
    expect(result.content[0]?.text).not.toContain('press Allow');
    const pageDown = setup({
      browser: () => ({ ok: false, code: 'ERROR', message: 'net::ERR_CONNECTION_REFUSED at http://localhost:3000/' }),
    });
    const down = await pageDown.call('agent_browser_open', { url: 'http://localhost:3000' });
    expect(down.content[0]?.text).not.toContain('remote-debugging');
  });

  it('tells the owner to press Allow when their Chrome waits for them to let Jarvis connect', async () => {
    const it = setup({
      browser: () => ({
        ok: false,
        code: 'ERROR',
        message:
          'Chrome is waiting for remote-debugging approval on port 9222 (Default). Approve the prompt in Chrome and retry.',
      }),
    });
    const result = await it.call('agent_browser_read', {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('press Allow');
    expect(result.content[0]?.text).not.toContain('chrome://inspect');
  });

  it('tells how to turn WebMCP on when a page tool cannot be listed', async () => {
    const it = setup({ browser: () => ({ ok: false, code: 'ERROR', message: 'modelContext is undefined' }) });
    const result = await it.call('agent_browser_tools', {});
    expect(result.content[0]?.text).toContain('chrome://flags/#enable-webmcp-testing');
  });

  it('says how to turn WebMCP on only when the page lists no tools', async () => {
    const none = setup({ browser: () => ({ ok: true, data: { tools: [] } }) });
    const empty = await none.call('agent_browser_tools', {});
    expect(empty.isError).toBeFalsy();
    expect(empty.content[0]?.text).toContain('chrome://flags/#enable-webmcp-testing');
    const some = setup({ browser: () => ({ ok: true, data: { tools: [{ name: 'add_todo' }] } }) });
    expect((await some.call('agent_browser_tools', {})).content[0]?.text).not.toContain('webmcp-testing');
  });

  it('counts only this Mac as local', () => {
    for (const url of [
      'http://localhost:3000',
      'http://app.localhost/',
      'http://127.0.0.1:8790',
      'http://[::1]:3000',
    ]) {
      expect(isLocalUrl(url)).toBe(true);
    }
    for (const url of ['https://example.com', 'http://localhost.example.com', 'http://192.168.1.2', 'http://0.0.0.0']) {
      expect(isLocalUrl(url)).toBe(false);
    }
  });
});

interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

function fakeMac(start: Frame = { x: 300, y: 200, width: 900, height: 600 }) {
  const displays = [
    { id: '1', bounds: { x: 0, y: 0, width: 1512, height: 982 }, is_primary: true, scale: 2 },
    { id: '2', bounds: { x: 1512, y: 0, width: 2560, height: 1440 }, is_primary: false, scale: 1 },
  ];
  const workAreas: Frame[] = [
    { x: 0, y: 38, width: 1512, height: 944 },
    { x: 1512, y: 25, width: 2560, height: 1415 },
  ];
  const target = { kind: 'window', id: 'w-7', title: 'localhost:3000', process: { pid: 7, instance: 'boot' } };
  const notReached: CliResult = {
    ok: false,
    code: 'TIMEOUT',
    message: 'Window operation did not reach its requested postcondition',
  };
  const mac = { frame: start };
  const workAreaAt = (x: number, y: number) =>
    workAreas[displays.findIndex(({ bounds: b }) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height)] ??
    workAreas[0]!;
  const overlap = (a: Frame, b: Frame) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const workAreaMostUnder = (frame: Frame) =>
    workAreas[
      displays.reduce(
        (best, { bounds }, i) => (overlap(frame, bounds) > overlap(frame, displays[best]!.bounds) ? i : best),
        0,
      )
    ]!;
  const number = (args: string[], name: string) => {
    const inline = args.find((arg) => arg.startsWith(`--${name}=`));
    return Number(inline ? inline.split('=')[1] : args[args.indexOf(`--${name}`) + 1]);
  };
  const desktop = (args: string[]): CliResult => {
    const frame = mac.frame;
    switch (args[0]) {
      case 'list-displays':
        return { ok: true, data: displays };
      case 'list-windows':
        return { ok: true, data: [{ ...target, app_name: 'Google Chrome', pid: 7, bounds: frame, is_focused: true }] };
      case 'maximize':
        mac.frame = { ...workAreaMostUnder(frame) };
        return { ok: true, data: { action: 'maximize', target } };
      case 'move-window': {
        const x = number(args, 'x');
        const y = number(args, 'y');
        mac.frame = { ...frame, x, y: Math.max(y, workAreaAt(x, y).y) };
        return mac.frame.y === y ? { ok: true, data: { action: 'move-window', target } } : notReached;
      }
      case 'resize-window': {
        const width = number(args, 'width');
        const height = number(args, 'height');
        const work = workAreaAt(frame.x, frame.y);
        mac.frame = { ...frame, width, height: Math.min(height, work.y + work.height - frame.y) };
        return mac.frame.height === height ? { ok: true, data: { action: 'resize-window', target } } : notReached;
      }
      default:
        return { ok: true, data: {} };
    }
  };
  return Object.assign(mac, { desktop });
}
