export const CHROME_PROTOCOL = 1;

export const NATIVE_HOST = 'dev.wwwyo.jarvis';

export const DEV_EXTENSION_ID = 'nagelnkmfcjjdimcjlflpnapohmncjah';

export const STORE_EXTENSION_IDS: readonly string[] = [];

export const EXTENSION_IDS: readonly string[] = [DEV_EXTENSION_ID, ...STORE_EXTENSION_IDS];

export const JARVIS_GROUP = 'Jarvis';

export const BROWSER_ACTS = ['click', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'scroll'] as const;
export type BrowserAct = (typeof BROWSER_ACTS)[number];

export const BROWSER_REF = /^@?[0-9a-f]{8}:e\d{1,6}$/;

export const READ_TABS = ['jarvis', 'front'] as const;
export type ReadTab = (typeof READ_TABS)[number];

export type Direction = 'up' | 'down' | 'left' | 'right';

export type BrowserCommand =
  | { kind: 'hello' }
  | { kind: 'open'; url: string }
  | { kind: 'read'; tab: ReadTab; all: boolean }
  | { kind: 'act'; action: BrowserAct; ref?: string; text?: string; direction?: Direction }
  | { kind: 'tools'; tool?: string }
  | { kind: 'call'; tool: string; input: Record<string, unknown>; origin?: string }
  | { kind: 'close' };

export interface BrowserRequest {
  id: number;
  command: BrowserCommand;
}

export const BROWSER_FAILURES = [
  'NOT_CONNECTED',
  'OUTDATED',
  'TIMEOUT',
  'STALE_REF',
  'CANCELED_BY_USER',
  'NO_WEBMCP',
  'NO_SUCH_TOOL',
  'NO_JARVIS_TAB',
  'NOT_READABLE',
  'DEBUGGER_BUSY',
  'BAD_STEP',
  'FAILED',
] as const;
export type BrowserFailure = (typeof BROWSER_FAILURES)[number];

export type BrowserReply =
  { id: number; ok: true; data: unknown } | { id: number; ok: false; code: BrowserFailure; message: string };

export type BrowserResult = { ok: true; data: unknown } | { ok: false; code: BrowserFailure; message: string };
