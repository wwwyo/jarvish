import { z } from 'zod';

export const SEND_KEYS = ['return', 'command-return'] as const;
export type SendKey = (typeof SEND_KEYS)[number];
export const DEFAULT_SEND_KEY: SendKey = 'return';
export const SEND_KEY_LABELS: Record<SendKey, string> = { return: 'Enter', 'command-return': '⌘Enter' };

export const SEND_ID = 'send';
export const NO_COMMAND = 'none';
export const MAX_COMMANDS = 30;
export const MAX_COMMAND_NAME = 40;
export const MAX_COMMAND_DESCRIPTION = 300;
export const MAX_COMMAND_URL = 2_000;
export const MAX_COMMAND_APP = 200;
export const MAX_COMMAND_SNIPPET = 500;

export const CUSTOM_KINDS = ['url', 'app', 'snippet'] as const;
export type CustomKind = (typeof CUSTOM_KINDS)[number];

export const COMMAND_PROBLEMS = [
  'too-many',
  'missing-send',
  'duplicate-id',
  'duplicate-name',
  'bad-id',
  'reserved-id',
  'bad-name',
  'bad-description',
  'bad-url',
  'bad-app',
  'bad-snippet',
  'bad-list',
] as const;
export type CommandProblem = (typeof COMMAND_PROBLEMS)[number];

export type CommandAction =
  | { kind: 'send'; key: SendKey }
  | { kind: 'url'; url: string }
  | { kind: 'app'; app: string }
  | { kind: 'snippet'; text: string };

export interface Command {
  id: string;
  name: string;
  description: string;
  on: boolean;
  action: CommandAction;
}

const ONE_LINE = /^[^\r\n\t]*$/;

export function isWebUrl(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const { protocol } = new URL(text);
  return protocol === 'http:' || protocol === 'https:';
}

const ACTION = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('send'), key: z.enum(SEND_KEYS) }),
  z.strictObject({
    kind: z.literal('url'),
    url: z.string().trim().max(MAX_COMMAND_URL, 'bad-url').refine(isWebUrl, 'bad-url'),
  }),
  z.strictObject({
    kind: z.literal('app'),
    app: z
      .string()
      .trim()
      .min(1, 'bad-app')
      .max(MAX_COMMAND_APP, 'bad-app')
      .regex(/^[^\r\n\t/]*$/, 'bad-app'),
  }),
  z.strictObject({
    kind: z.literal('snippet'),
    text: z
      .string()
      .max(MAX_COMMAND_SNIPPET, 'bad-snippet')
      .regex(ONE_LINE, 'bad-snippet')
      .refine((text) => text.trim() !== '', 'bad-snippet'),
  }),
]);

const COMMAND = z.strictObject({
  id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'bad-id')
    .refine((id) => id !== NO_COMMAND, 'reserved-id'),
  name: z.string().trim().min(1, 'bad-name').max(MAX_COMMAND_NAME, 'bad-name').regex(ONE_LINE, 'bad-name'),
  description: z.string().trim().max(MAX_COMMAND_DESCRIPTION, 'bad-description'),
  on: z.boolean(),
  action: ACTION,
});

export function nameKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase();
}

function repeats(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

export const COMMAND_LIST = z
  .array(COMMAND)
  .max(MAX_COMMANDS, 'too-many')
  .superRefine((list, ctx) => {
    const sends = list.filter((command) => command.action.kind === 'send');
    if (sends.length !== 1 || sends[0]?.id !== SEND_ID) ctx.addIssue({ code: 'custom', message: 'missing-send' });
    if (repeats(list.map((command) => command.id))) ctx.addIssue({ code: 'custom', message: 'duplicate-id' });
    if (repeats(list.map((command) => nameKey(command.name))))
      ctx.addIssue({ code: 'custom', message: 'duplicate-name' });
  });

function messages(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.flatMap((issue) => [
    issue.message,
    ...(issue.code === 'invalid_union' ? issue.errors.flatMap(messages) : []),
  ]);
}

export type CommandsChecked = { ok: true; commands: Command[] } | { ok: false; problem: CommandProblem };

export function checkCommands(input: unknown): CommandsChecked {
  const parsed = COMMAND_LIST.safeParse(input);
  if (parsed.success) return { ok: true, commands: parsed.data };
  const said = messages(parsed.error.issues);
  return { ok: false, problem: COMMAND_PROBLEMS.find((problem) => said.includes(problem)) ?? 'bad-list' };
}

export function defaultCommands(send: { name: string; description: string }): Command[] {
  return [{ id: SEND_ID, ...send, on: true, action: { kind: 'send', key: DEFAULT_SEND_KEY } }];
}

export function commandTarget(action: CommandAction): string | null {
  switch (action.kind) {
    case 'send':
      return null;
    case 'url':
      return action.url;
    case 'app':
      return action.app;
    case 'snippet':
      return action.text;
  }
}
