// What Jarvis may do on the Mac by itself, what it asks the owner about first, and what it never does.
// The owner sets it in control-policy.json in Jarvis's data folder; it is read once when the wrapper starts,
// so Jarvis cannot loosen it for the turn it is in.
import { existsSync, readFileSync } from 'node:fs';

export type Decision = 'allow' | 'ask' | 'deny';

/**
 * look: list apps, windows and displays, read an app's screen or a page.
 * open: open an app, or a page on this Mac (localhost). visit: open a page on the internet, which tells that
 * site the address, so a page Jarvis read cannot send it anywhere unasked. arrange: bring a window forward,
 * move, resize, tile it.
 * operate: click, type, press keys, run a page's WebMCP tool. quit: quit an app.
 * panel: work the components of a visual Jarvis drew on its own panel, which reaches nothing outside its frame.
 */
export const ACTIONS = ['look', 'open', 'visit', 'arrange', 'operate', 'quit', 'panel'] as const;
export type ActionKind = (typeof ACTIONS)[number];

export type Policy = Record<ActionKind, Decision>;

export const DEFAULT_POLICY: Policy = {
  look: 'allow',
  open: 'allow',
  visit: 'ask',
  arrange: 'allow',
  operate: 'ask',
  quit: 'ask',
  panel: 'allow',
};

const DECISIONS: readonly string[] = ['allow', 'ask', 'deny'];

/** The defaults, with whatever the file sets on top. A file that cannot be read is an error, not the defaults. */
export function readPolicy(path: string): Policy {
  if (!existsSync(path)) return { ...DEFAULT_POLICY };
  const body = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(`${path} is not a JSON object`);
  const policy = { ...DEFAULT_POLICY };
  for (const [key, value] of Object.entries(body)) {
    if (!(ACTIONS as readonly string[]).includes(key)) throw new Error(`${path}: unknown action kind ${key}`);
    if (typeof value !== 'string' || !DECISIONS.includes(value)) {
      throw new Error(`${path}: ${key} must be allow, ask or deny`);
    }
    policy[key as ActionKind] = value as Decision;
  }
  return policy;
}
