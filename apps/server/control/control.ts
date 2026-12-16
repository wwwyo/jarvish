import { type ActionRequest, ALLOW, ALWAYS } from '@meow/shared/action.ts';

import { alwaysOptions, permissionOptions } from '../answers.ts';
import type { ToolPermissions } from '../tool-permissions.ts';
import type { Words } from '../words/index.ts';
import type { ActionKind, Policy } from './policy.ts';

export const ROLES = ['conversation', 'screen', 'mac', 'memory', 'settings', 'debug'] as const;
export type Role = (typeof ROLES)[number];
export const MAC_MCP: Role = 'mac';
const CONNECTOR_SERVER = 'claude_ai_';
export const CONNECTOR_PREFIX = `mcp__${CONNECTOR_SERVER}`;

export const FORBIDDEN = "The user's settings forbid this kind of step.";
export const NOT_ALLOWED = 'The user did not allow it.';
export const NOT_PASSED =
  "This call did not pass Jarvis's control, so it did not run. Call the tool as an ordinary tool call, not from code.";
export const NOT_REACHABLE =
  "Jarvis reaches only its own MCP servers, the servers the user added, their plugins' servers and the claude.ai connectors, so this tool does not run.";
export const MAX_DETAIL = 1_000;
export const TOO_LONG_TO_ASK =
  'This step is too long to show in full on the confirmation card. Make it shorter or split it into several steps, so the user can check what it does.';

export type Rule =
  | { type: 'own' }
  | { type: 'refuse'; message: string }
  | { type: 'mac'; kind: ActionKind; step: string | null; detail?: string; readsToo?: boolean }
  | { type: 'server'; server: string; tool: string };

export type Verdict = { allowed: true } | { allowed: false; reason: string };

export interface Asking {
  action(request: ActionRequest): Promise<string | null>;
  words(): Words;
}

export type RuleSource = (token: string, role: Role, tool: string, input: Record<string, unknown>) => Promise<Rule>;

export interface ControlOptions {
  policy: Policy;
  permissions: ToolPermissions;
  rules: RuleSource;
}

const GRANT_MS = 10 * 60_000;

interface Grant {
  token: string;
  tool: string;
  input: Record<string, unknown>;
  until: number;
}

export class Control {
  readonly #options: ControlOptions;
  #grants: Grant[] = [];

  constructor(options: ControlOptions) {
    this.#options = options;
  }

  get policy(): Policy {
    return this.#options.policy;
  }

  async decide(token: string, toolName: string, input: unknown, asking: Asking): Promise<Verdict> {
    const args = objectOf(input);
    const own = roleTool(toolName);
    if (own) {
      const rule = await this.#options.rules(token, own.role, own.tool, args);
      const verdict = await this.#judge(rule, args, asking);
      if (verdict.allowed && rule.type !== 'own') this.#give(token, toolName, args);
      return verdict;
    }
    if (toolName.startsWith(CONNECTOR_PREFIX)) {
      const [server = '', tool = ''] = toolName.slice('mcp__'.length).split(/__(.*)/s);
      return this.#server(toolName, server, tool, args, asking);
    }
    const found = this.#options.permissions.find(toolName);
    if (!found) return refused(NOT_REACHABLE);
    return this.#server(toolName, found.server.name, found.tool, args, asking);
  }

  passed(token: string, tool: string, input: unknown): boolean {
    const now = Date.now();
    this.#grants = this.#grants.filter((grant) => grant.until > now);
    const args = objectOf(input);
    const given = stableJson(args);
    const index = this.#grants.findIndex(
      (grant) =>
        grant.token === token &&
        grant.tool === tool &&
        Object.keys(args).every((key) => key in grant.input) &&
        stableJson(picked(grant.input, args)) === given,
    );
    if (index < 0) return false;
    this.#grants.splice(index, 1);
    return true;
  }

  async #judge(rule: Rule, args: Record<string, unknown>, asking: Asking): Promise<Verdict> {
    switch (rule.type) {
      case 'own':
        return { allowed: true };
      case 'refuse':
        return refused(rule.message);
      case 'mac':
        return this.#mac(rule, asking);
      case 'server':
        return this.#server(`mcp__${rule.server}__${rule.tool}`, rule.server, rule.tool, args, asking);
    }
  }

  async #mac(rule: Extract<Rule, { type: 'mac' }>, asking: Asking): Promise<Verdict> {
    const policy = this.#options.policy;
    const kinds: ActionKind[] = rule.readsToo ? ['look', rule.kind] : [rule.kind];
    if (kinds.some((kind) => policy[kind] === 'deny')) return refused(FORBIDDEN);
    if (rule.readsToo && policy.look === 'ask' && !(await this.#ask(null, undefined, asking))) {
      return refused(NOT_ALLOWED);
    }
    if (policy[rule.kind] === 'allow') return { allowed: true };
    if (rule.detail && rule.detail.length > MAX_DETAIL) return refused(TOO_LONG_TO_ASK);
    return (await this.#ask(rule.step, rule.detail, asking)) ? { allowed: true } : refused(NOT_ALLOWED);
  }

  async #ask(step: string | null, detail: string | undefined, asking: Asking): Promise<boolean> {
    const w = asking.words();
    const choice = await asking.action({
      kind: 'permission',
      question: w.ask(step ?? w.step.operateMac),
      options: permissionOptions(w),
      ...(detail ? { detail } : {}),
    });
    return choice === ALLOW;
  }

  async #server(
    fullName: string,
    server: string,
    tool: string,
    args: Record<string, unknown>,
    asking: Asking,
  ): Promise<Verdict> {
    const permissions = this.#options.permissions;
    if (permissions.allows(fullName)) return { allowed: true };
    const w = asking.words();
    const found = permissions.find(fullName);
    const settable = found !== null;
    const label = found?.server.label ?? connectorName(server);
    const detail = clip(JSON.stringify(args));
    const choice = await asking.action({
      kind: 'permission',
      question: w.ask(w.step.callTool([label, tool])),
      options: settable ? alwaysOptions(w) : permissionOptions(w),
      ...(detail !== '{}' ? { detail } : {}),
    });
    if (settable && choice === ALWAYS) permissions.allowAlways(fullName);
    return choice === ALLOW || (settable && choice === ALWAYS) ? { allowed: true } : refused(NOT_ALLOWED);
  }

  #give(token: string, tool: string, input: Record<string, unknown>): void {
    this.#grants.push({ token, tool, input, until: Date.now() + GRANT_MS });
  }
}

export function roleUrl(base: string, role: Role): string {
  return `${base.replace(/\/+$/, '')}/${role}`;
}

export function roleTool(toolName: string): { role: Role; tool: string } | null {
  if (!toolName.startsWith('mcp__')) return null;
  const [server, tool] = toolName.slice('mcp__'.length).split(/__(.*)/s);
  const role = ROLES.find((each) => each === server);
  return role && tool ? { role, tool } : null;
}

export function connectorName(server: string): string {
  return server.startsWith(CONNECTOR_SERVER) ? server.slice(CONNECTOR_SERVER.length).replaceAll('_', ' ') : server;
}

function refused(reason: string): Verdict {
  return { allowed: false, reason };
}

function objectOf(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

function clip(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
}

function picked(input: Record<string, unknown>, like: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(like).map((key) => [key, input[key]]));
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stableJson(inner)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
