import { existsSync, readFileSync } from 'node:fs';

export type Decision = 'allow' | 'ask' | 'deny';

export const ACTIONS = ['look', 'read_tab', 'open', 'visit', 'arrange', 'operate', 'quit', 'panel', 'rewrite'] as const;
export type ActionKind = (typeof ACTIONS)[number];

export type Policy = Record<ActionKind, Decision>;

export const DEFAULT_POLICY: Policy = {
  look: 'allow',
  read_tab: 'ask',
  open: 'allow',
  visit: 'ask',
  arrange: 'allow',
  operate: 'ask',
  quit: 'ask',
  panel: 'allow',
  rewrite: 'allow',
};

const DECISIONS: readonly string[] = ['allow', 'ask', 'deny'];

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
