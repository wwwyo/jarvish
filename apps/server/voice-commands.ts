import { type Command, type CommandAction, NO_COMMAND, type SendKey } from '@meow/shared/commands.ts';
import type { Language } from '@meow/shared/language.ts';
import { z } from 'zod';

export const RUN_CONFIDENCE = 0.8;

const URL_SYSTEM_ONE = 'https://api.typesafe.ai/v1/systemone';
const MODEL = 'jev-latest';
const TIMEOUT_MS = 4_000;
const MAX_SAID = 2_000;

const STEPS: Record<CommandAction['kind'], string> = {
  send: 'sends what is in the text field the user last dictated into, as pressing its send key does',
  url: 'opens a web page',
  app: 'opens an app',
  snippet: 'types a fixed text into the text field the user last dictated into',
};

const COMMAND_QUESTION =
  'The user said `said` by voice to their AI assistant. Which of their voice commands does it ask to run?';
const NONE_CRITERION =
  'None of the commands: `said` asks the assistant for something else, or only mentions a command’s name (「送信は明日にします」).';

function commandCriteria(commands: readonly Command[]): Record<string, string> {
  return Object.fromEntries([
    ...commands.map((command) => {
      const when = command.description === '' ? '' : ` ${command.description}`;
      return [command.id, `${command.name}:${when} (${STEPS[command.action.kind]})`];
    }),
    [NO_COMMAND, NONE_CRITERION],
  ]);
}

function onCommands(commands: readonly Command[]): Command[] {
  return commands.filter((command) => command.on);
}

export interface SaidTurn {
  said: string;
  language: Language;
  commands: readonly Command[];
}

export interface Picked {
  id: string;
  confidence: number;
}

export type Checked = { picked: Picked | null } | 'skipped' | 'failed';

export type CommandCheck = (said: SaidTurn) => Promise<Checked>;

export interface CommandCheckOptions {
  readKey(): Promise<string | null>;
  fetch?: typeof fetch;
}

const commandAnswer = z.object({
  answers: z.object({ command: z.object({ choice: z.string(), confidence: z.number().min(0).max(1) }) }),
});

function checked(body: unknown, asked: readonly Command[]): Checked {
  const parsed = commandAnswer.safeParse(body);
  if (!parsed.success) return 'failed';
  const { choice, confidence } = parsed.data.answers.command;
  return { picked: asked.some((each) => each.id === choice) ? { id: choice, confidence } : null };
}

export function commandChecker(options: CommandCheckOptions): CommandCheck {
  const send = options.fetch ?? fetch;
  return async ({ said, language, commands }) => {
    const asked = onCommands(commands);
    if (asked.length === 0) return 'skipped';
    const key = await options.readKey().catch(() => null);
    if (!key) return 'skipped';
    try {
      const response = await send(URL_SYSTEM_ONE, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: MODEL,
          state: { language, said },
          questions: {
            command: { type: 'choice', instructions: COMMAND_QUESTION, criteria: commandCriteria(asked) },
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        console.error(`[jarvis] command check: Jev answered HTTP ${response.status}`);
        return 'failed';
      }
      const answer = checked(await response.json(), asked);
      if (answer === 'failed') console.error('[jarvis] command check: Jev answered something else');
      return answer;
    } catch (error) {
      console.error('[jarvis] command check: Jev could not be reached:', error instanceof Error ? error.name : 'error');
      return 'failed';
    }
  };
}

export type CommandRun =
  | { id: string; kind: 'send'; key: SendKey }
  | { id: string; kind: 'snippet'; text: string }
  | { id: string; kind: 'url' | 'app' };

function commandRun(command: Command): CommandRun {
  const { id, action } = command;
  switch (action.kind) {
    case 'send':
      return { id, kind: 'send', key: action.key };
    case 'snippet':
      return { id, kind: 'snippet', text: action.text };
    case 'url':
    case 'app':
      return { id, kind: action.kind };
  }
}

export function commandToRun(checked: Checked, commands: readonly Command[]): CommandRun | null {
  if (typeof checked === 'string' || !checked.picked || checked.picked.confidence < RUN_CONFIDENCE) return null;
  const { id } = checked.picked;
  const command = onCommands(commands).find((each) => each.id === id);
  return command ? commandRun(command) : null;
}

export const commandCheckBody = z.object({ said: z.string().trim().min(1).max(MAX_SAID) });
