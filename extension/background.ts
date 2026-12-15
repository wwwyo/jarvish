import {
  type BrowserCommand,
  type BrowserFailure,
  type BrowserReply,
  type BrowserResult,
  CHROME_PROTOCOL,
  type Direction,
  JARVIS_GROUP,
  NATIVE_HOST,
} from '../src/chrome.ts';
import { keyEvents } from './keys.ts';
import type { PageGlobal } from './page-api.ts';
import { takingTurns } from './turns.ts';

const RETRY = 'jarvis-connect';
const IDLE_DETACH_MS = 10_000;
const LOAD_WAIT_MS = 15_000;
const TURN_MS = 30_000;
const OWN_TAB = 'jarvisTab';
const OPENING = -1;
const TOO_LONG = 'That step took too long, so Jarvis stopped it partway. Read the page before trying again.';

const inTurn = takingTurns(TURN_MS);

let port: chrome.runtime.Port | null = null;
let backoffMs = 1_000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function connect(): void {
  if (port) return;
  clearTimeout(retryTimer);
  const opened = chrome.runtime.connectNative(NATIVE_HOST);
  port = opened;
  opened.onMessage.addListener((message) => void answer(opened, message));
  opened.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port === opened) port = null;
    retryTimer = setTimeout(connect, backoffMs);
    backoffMs = Math.min(backoffMs * 2, 20_000);
    void chrome.alarms.create(RETRY, { periodInMinutes: 1 });
  });
}

async function answer(from: chrome.runtime.Port, message: unknown): Promise<void> {
  if (!isRequest(message)) return;
  backoffMs = 1_000;
  void chrome.alarms.clear(RETRY);
  let result: BrowserResult;
  try {
    result = await run(message.command);
  } catch (error) {
    result = failed('FAILED', (error as Error).message ?? String(error));
  }
  const reply: BrowserReply = { id: message.id, ...result };
  if (port === from) from.postMessage(reply);
}

function isRequest(message: unknown): message is { id: number; command: BrowserCommand } {
  if (!message || typeof message !== 'object') return false;
  const { id, command } = message as Record<string, unknown>;
  return (
    typeof id === 'number' &&
    !!command &&
    typeof command === 'object' &&
    typeof (command as Record<string, unknown>).kind === 'string'
  );
}

function ok(data: unknown): BrowserResult {
  return { ok: true, data };
}

function failed(code: BrowserFailure, message: string): BrowserResult {
  return { ok: false, code, message };
}

async function run(command: BrowserCommand): Promise<BrowserResult> {
  switch (command.kind) {
    case 'hello':
      return ok({ protocol: CHROME_PROTOCOL, version: chrome.runtime.getManifest().version });
    case 'open': {
      const { url } = command;
      return inTurn(OPENING, () => open(url));
    }
    case 'close': {
      const tab = await jarvisTab();
      if (tab?.id === undefined) return ok({ closed: false });
      await chrome.tabs.remove(tab.id);
      await chrome.storage.session.remove(OWN_TAB);
      return ok({ closed: true });
    }
    case 'read': {
      const tab = command.tab === 'front' ? await frontTab() : await jarvisTab();
      if (tab?.id === undefined) return noTab(command.tab);
      const read = await onPage(tab.id, null, (all) => (globalThis as PageGlobal).jarvisPage?.read(all), [command.all]);
      return read.ok ? ok(read.value) : read.failure;
    }
    case 'act':
      return act(command);
    case 'tools':
    case 'call':
      return webmcp(command);
  }
  return failed('BAD_STEP', 'Jarvis sent a step this extension does not know. Reload the extension.');
}

function noTab(which: 'jarvis' | 'front'): BrowserResult {
  return which === 'jarvis'
    ? failed('NO_JARVIS_TAB', 'Jarvis has no tab open. Open a page with browser_open first.')
    : failed('NOT_READABLE', 'No Chrome window is in front.');
}

async function jarvisTab(): Promise<chrome.tabs.Tab | null> {
  const stored = (await chrome.storage.session.get(OWN_TAB))[OWN_TAB];
  if (typeof stored !== 'number') return null;
  const tab = await chrome.tabs.get(stored).catch(() => null);
  if (!tab) await chrome.storage.session.remove(OWN_TAB);
  return tab;
}

async function frontTab(): Promise<chrome.tabs.Tab | null> {
  const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
  if (window.id === undefined) return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: window.id });
  return tab ?? null;
}

async function open(url: string): Promise<BrowserResult> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return failed('BAD_STEP', 'Only http and https pages can be opened.');
  }
  let tab = await jarvisTab();
  if (tab?.id !== undefined) {
    tab = await chrome.tabs.update(tab.id, { url });
  } else {
    const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    tab = await chrome.tabs.create({
      url,
      active: false,
      ...(window?.id === undefined ? {} : { windowId: window.id }),
    });
    if (tab.id !== undefined) {
      await chrome.storage.session.set({ [OWN_TAB]: tab.id });
      await showAsJarvis(tab.id);
    }
  }
  if (tab.id === undefined) return failed('FAILED', 'Chrome did not open the tab.');
  const loaded = await loadedTab(tab.id);
  if (!loaded) return failed('NO_JARVIS_TAB', 'The tab was closed while the page loaded.');
  return ok({ url: loaded.url ?? url, title: loaded.title ?? '' });
}

async function showAsJarvis(tabId: number): Promise<void> {
  try {
    const group = await chrome.tabs.group({ tabIds: tabId });
    await chrome.tabGroups.update(group, { title: JARVIS_GROUP, color: 'blue' });
  } catch {
    return;
  }
}

function loadedTab(tabId: number): Promise<chrome.tabs.Tab | null> {
  const deadline = Date.now() + LOAD_WAIT_MS;
  return new Promise((resolve) => {
    const poll = async () => {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.status === 'complete' || Date.now() >= deadline) return resolve(tab);
      setTimeout(poll, 200);
    };
    setTimeout(poll, 200);
  });
}

type Ran<T> = { ok: true; value: T } | { ok: false; failure: BrowserResult };

async function onPage<Args extends unknown[], T>(
  tabId: number,
  expired: AbortSignal | null,
  func: (...args: Args) => T | undefined,
  args: Args,
): Promise<Ran<T>> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['page.js'] });
    if (expired?.aborted) return { ok: false, failure: failed('FAILED', TOO_LONG) };
    const [done] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args });
    if (done?.result === undefined || done.result === null) {
      return { ok: false, failure: failed('NOT_READABLE', 'The page did not answer. Try again once it has loaded.') };
    }
    return { ok: true, value: done.result as T };
  } catch (error) {
    return {
      ok: false,
      failure: failed(
        'NOT_READABLE',
        `Chrome does not let extensions read this tab (${(error as Error).message}). Pages like chrome:// and the Web Store cannot be read.`,
      ),
    };
  }
}

async function onPageAnswer<Args extends unknown[], T extends { ok: boolean }>(
  tabId: number,
  expired: AbortSignal,
  func: (...args: Args) => T | undefined,
  args: Args,
): Promise<{ ok: true; value: Extract<T, { ok: true }> } | { ok: false; failure: BrowserResult }> {
  const ran = await onPage(tabId, expired, func, args);
  if (!ran.ok) return ran;
  const value = ran.value as T & { code?: BrowserFailure; message?: string };
  if (!value.ok) return { ok: false, failure: failed(value.code ?? 'FAILED', value.message ?? '') };
  return { ok: true, value: value as Extract<T, { ok: true }> };
}

type Act = Extract<BrowserCommand, { kind: 'act' }>;

async function act(command: Act): Promise<BrowserResult> {
  const tab = await jarvisTab();
  if (tab?.id === undefined) return noTab('jarvis');
  const tabId = tab.id;
  return inTurn(tabId, (expired) => actOn(tabId, command, expired));
}

async function actOn(tabId: number, command: Act, expired: AbortSignal): Promise<BrowserResult> {
  const { action, ref, text } = command;
  const needRef = (): BrowserResult | null => (ref ? null : failed('BAD_STEP', `${action} needs ref.`));
  switch (action) {
    case 'click': {
      const missing = needRef();
      if (missing) return missing;
      return click(tabId, ref as string, action, expired);
    }
    case 'check':
    case 'uncheck': {
      const missing = needRef();
      if (missing) return missing;
      const state = await onPageAnswer(tabId, expired, (at) => (globalThis as PageGlobal).jarvisPage?.checked(at), [
        ref as string,
      ]);
      if (!state.ok) return state.failure;
      if (state.value.checked === null) return failed('BAD_STEP', `${action} works only on a checkbox or a switch.`);
      const wanted = action === 'check';
      if (!wanted && state.value.radio) {
        return failed('BAD_STEP', 'A radio button cannot be unchecked: check another of its options instead.');
      }
      if (state.value.checked === wanted) return ok({ done: action, already: true });
      const pressed = await click(tabId, ref as string, action, expired);
      if (!pressed.ok) return pressed;
      const after = await onPageAnswer(tabId, expired, (at) => (globalThis as PageGlobal).jarvisPage?.checked(at), [
        ref as string,
      ]);
      if (!after.ok) return after.failure;
      if (after.value.checked !== wanted) {
        return failed(
          'FAILED',
          `Jarvis pressed it, but it still reads ${wanted ? 'unchecked' : 'checked'}. Read the page before trying again.`,
        );
      }
      return pressed;
    }
    case 'fill':
    case 'type': {
      const missing = needRef();
      if (missing) return missing;
      if (text === undefined) return failed('BAD_STEP', `${action} needs text.`);
      if (action === 'type' && text === '') return ok({ done: action });
      const focused = await onPageAnswer(
        tabId,
        expired,
        (at: string, all: boolean) => (globalThis as PageGlobal).jarvisPage?.focus(at, all),
        [ref as string, action === 'fill'],
      );
      if (!focused.ok) return focused.failure;
      return trusted(tabId, action, expired, async (send) => {
        if (text === '') {
          for (const event of keyEvents('Backspace') ?? []) await send('Input.dispatchKeyEvent', event);
        } else await send('Input.insertText', { text });
      });
    }
    case 'press': {
      const events = text ? keyEvents(text) : null;
      if (!events) return failed('BAD_STEP', 'press needs keys in text, such as Enter, Tab or cmd+a.');
      if (ref) {
        const focused = await onPageAnswer(
          tabId,
          expired,
          (at: string, all: boolean) => (globalThis as PageGlobal).jarvisPage?.focus(at, all),
          [ref, false],
        );
        if (!focused.ok) return focused.failure;
      }
      return trusted(tabId, action, expired, async (send) => {
        for (const event of events) await send('Input.dispatchKeyEvent', event);
      });
    }
    case 'select': {
      const missing = needRef();
      if (missing) return missing;
      if (text === undefined) return failed('BAD_STEP', 'select needs text (the option).');
      const chosen = await onPageAnswer(
        tabId,
        expired,
        (at: string, option: string) => (globalThis as PageGlobal).jarvisPage?.choose(at, option),
        [ref as string, text],
      );
      return chosen.ok ? ok({ done: action, chosen: chosen.value.chosen }) : chosen.failure;
    }
    case 'scroll': {
      const direction: Direction = command.direction ?? 'down';
      const scrolled = await onPageAnswer(
        tabId,
        expired,
        (at: string | null, way: Direction) => (globalThis as PageGlobal).jarvisPage?.scroll(at, way),
        [ref ?? null, direction],
      );
      return scrolled.ok ? ok({ done: action }) : scrolled.failure;
    }
  }
  return failed('BAD_STEP', 'Unknown step.');
}

async function click(tabId: number, ref: string, action: string, expired: AbortSignal): Promise<BrowserResult> {
  const point = await onPageAnswer(tabId, expired, (at) => (globalThis as PageGlobal).jarvisPage?.point(at), [ref]);
  if (!point.ok) return point.failure;
  const { x, y } = point.value;
  return trusted(tabId, action, expired, async (send) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  });
}

const attached = new Map<number, ReturnType<typeof setTimeout> | undefined>();
const canceledByUser = new Set<number>();

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined) return;
  clearTimeout(attached.get(source.tabId));
  attached.delete(source.tabId);
  if (reason === 'canceled_by_user') canceledByUser.add(source.tabId);
});

const CANCELED =
  "The user stopped Jarvis from operating this tab (they pressed Cancel on Chrome's bar). Do not try again unless they ask.";

type Send = (method: string, params: object) => Promise<unknown>;

async function trusted(
  tabId: number,
  action: string,
  expired: AbortSignal,
  steps: (send: Send) => Promise<void>,
): Promise<BrowserResult> {
  if (canceledByUser.delete(tabId)) return failed('CANCELED_BY_USER', CANCELED);
  const target = { tabId };
  if (!attached.has(tabId)) {
    try {
      await chrome.debugger.attach(target, '1.3');
    } catch (error) {
      return failed(
        'DEBUGGER_BUSY',
        `Chrome did not let Jarvis operate this tab (${(error as Error).message}). If DevTools is open on it, ask the user to close DevTools.`,
      );
    }
    attached.set(tabId, undefined);
  }
  clearTimeout(attached.get(tabId));
  try {
    await steps((method, params) => {
      expired.throwIfAborted();
      return chrome.debugger.sendCommand(target, method, params);
    });
    return ok({ done: action });
  } catch (error) {
    if (canceledByUser.delete(tabId)) return failed('CANCELED_BY_USER', CANCELED);
    if (expired.aborted) return failed('FAILED', TOO_LONG);
    return failed('FAILED', (error as Error).message ?? String(error));
  } finally {
    if (attached.has(tabId)) {
      clearTimeout(attached.get(tabId));
      attached.set(
        tabId,
        setTimeout(() => {
          attached.delete(tabId);
          void chrome.debugger.detach(target).catch(() => undefined);
        }, IDLE_DETACH_MS),
      );
    }
  }
}

type WebMcp = Extract<BrowserCommand, { kind: 'tools' | 'call' }>;
type WebMcpAnswer =
  { ok: true; data: unknown } | { ok: false; code: 'NO_WEBMCP' | 'NO_SUCH_TOOL' | 'FAILED'; message: string };

async function webmcp(command: WebMcp): Promise<BrowserResult> {
  const tab = await jarvisTab();
  if (tab?.id === undefined) return noTab('jarvis');
  const tool = command.kind === 'call' ? command.tool : (command.tool ?? null);
  const input = command.kind === 'call' ? command.input : null;
  const origin = command.kind === 'call' ? (command.origin ?? null) : null;
  try {
    const [done] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      world: 'MAIN',
      func: pageTools,
      args: [command.kind, tool, input, origin],
    });
    const answered = done?.result;
    if (!answered) return failed('FAILED', 'The page did not answer.');
    return answered.ok ? ok(answered.data) : failed(answered.code, answered.message);
  } catch (error) {
    return failed('NOT_READABLE', `Chrome does not let extensions use this tab (${(error as Error).message}).`);
  }
}

async function pageTools(
  kind: 'tools' | 'call',
  name: string | null,
  input: Record<string, unknown> | null,
  origin: string | null,
): Promise<WebMcpAnswer> {
  type Tool = {
    name: string;
    title?: string;
    description?: string;
    origin?: string;
    inputSchema?: unknown;
    annotations?: unknown;
  };
  type ModelContext = {
    getTools(): Promise<Iterable<Tool>>;
    executeTool(tool: Tool, input: unknown): Promise<unknown>;
  };
  const context =
    (document as { modelContext?: ModelContext }).modelContext ??
    (navigator as { modelContext?: ModelContext }).modelContext;
  if (!context) return { ok: false, code: 'NO_WEBMCP', message: 'This page offers no WebMCP tools.' };
  const plain = (value: unknown): unknown => {
    if (value === undefined) return null;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  };
  try {
    const tools = [...(await context.getTools())];
    const shown = (tool: Tool, withSchema: boolean) => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description ?? '',
      ...(tool.origin ? { origin: tool.origin } : {}),
      ...(withSchema
        ? {
            inputSchema: plain(
              typeof tool.inputSchema === 'string' ? JSON.parse(tool.inputSchema) : (tool.inputSchema ?? null),
            ),
            annotations: plain(tool.annotations ?? null),
          }
        : {}),
    });
    const matches = tools.filter((tool) => tool.name === name && (origin === null || tool.origin === origin));
    if (kind === 'tools') {
      if (name === null) return { ok: true, data: { tools: tools.map((tool) => shown(tool, false)) } };
      if (matches.length === 0) return { ok: false, code: 'NO_SUCH_TOOL', message: `The page has no tool "${name}".` };
      return { ok: true, data: { tools: matches.map((tool) => shown(tool, true)) } };
    }
    const [tool, ...others] = matches;
    if (!tool) return { ok: false, code: 'NO_SUCH_TOOL', message: `The page has no tool "${name}".` };
    if (others.length > 0) {
      return { ok: false, code: 'NO_SUCH_TOOL', message: `Several origins offer "${name}": pass origin.` };
    }
    let result: unknown;
    try {
      result = await context.executeTool(tool, input ?? {});
    } catch (error) {
      if (!String((error as Error).message).startsWith('Failed to parse input')) throw error;
      result = await context.executeTool(tool, JSON.stringify(input ?? {}));
    }
    return { ok: true, data: { result: plain(result) } };
  } catch (error) {
    return { ok: false, code: 'FAILED', message: String((error as Error)?.message ?? error) };
  }
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY) connect();
});
connect();
