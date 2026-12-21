import { existsSync, readFileSync } from 'node:fs';

export type Decision = 'allow' | 'ask' | 'deny';

export const ACTIONS = ['look', 'open', 'visit', 'panel'] as const;
export type ActionKind = (typeof ACTIONS)[number];

export type Policy = Record<ActionKind, Decision>;

export const DEFAULT_POLICY: Policy = {
  look: 'allow',
  open: 'allow',
  visit: 'ask',
  panel: 'allow',
};

const DECISIONS: readonly string[] = ['allow', 'ask', 'deny'];
const FORMER_ACTIONS: readonly string[] = ['arrange', 'operate', 'quit', 'rewrite'];

export function readPolicy(path: string): Policy {
  if (!existsSync(path)) return { ...DEFAULT_POLICY };
  const body = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(`${path} is not a JSON object`);
  const policy = { ...DEFAULT_POLICY };
  for (const [key, value] of Object.entries(body)) {
    if (FORMER_ACTIONS.includes(key)) continue;
    if (!(ACTIONS as readonly string[]).includes(key)) throw new Error(`${path}: unknown action kind ${key}`);
    if (typeof value !== 'string' || !DECISIONS.includes(value)) {
      throw new Error(`${path}: ${key} must be allow, ask or deny`);
    }
    policy[key as ActionKind] = value as Decision;
  }
  return policy;
}
