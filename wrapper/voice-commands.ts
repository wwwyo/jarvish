// The assistant's name, how the owner calls it, and the voice's command dictionary: short phrases the voice acts on
// itself instead of sending them as words. There is one command, `clear`, which starts the conversation over, as
// clearing it does (the talk so far is let go, POST /conversations/:id/clear). No phrase stops the assistant: talking
// while it speaks cuts it off. The owner edits the dictionary in the settings window; until they do, it is the
// defaults below. The name and the calling are kept apart from it (the first-run steps or the settings window): the
// voice gives the calling to the transcriber as a word to hear right, the harness tells the model the name with each
// message, and either is taken off the front of a spoken answer to a question. The voice reads all of it
// (GET /assistant).
import { Hono } from 'hono';
import { z } from 'zod';

import type { Language } from '../src/language.ts';

export const COMMAND_ACTIONS = ['clear'] as const;
export type CommandAction = (typeof COMMAND_ACTIONS)[number];

export interface VoiceCommand {
  phrase: string;
  action: CommandAction;
}

export interface Assistant {
  /** The assistant's name, as it is written. */
  name: string;
  /** How the owner calls it aloud, as the voice hears it (ジャービス for Jarvis). */
  calling: string;
}

export const DEFAULT_NAME = 'Jarvis';

/** The calling of the default name in each language. */
const DEFAULT_CALLING: Record<Language, string> = { en: 'Jarvis', ja: 'ジャービス' };

/** The phrases that start the conversation over. */
const DEFAULT_CLEARS = ['会話をクリア', '新しい会話', 'clear the conversation', 'new conversation'];

/** The ways the default name is called and heard, besides its calling. */
const DEFAULT_CALLS = ['ジャービス', 'ジャーヴィス', 'じゃーびす', 'Jarvis'];

export const MAX_COMMANDS = 100;
const MAX_PHRASE = 40;
const MAX_NAME = 30;

/** Width and case folded, spaces and punctuation dropped: how the voice compares phrases. */
export function normalizePhrase(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

const phrase = z
  .string()
  .trim()
  .min(1)
  .max(MAX_PHRASE)
  .refine((text) => normalizePhrase(text).length > 0);
const name = z
  .string()
  .trim()
  .min(1)
  .max(MAX_NAME)
  .refine((text) => normalizePhrase(text).length > 0);

const unique = (commands: { phrase: string }[]) =>
  new Set(commands.map((each) => normalizePhrase(each.phrase))).size === commands.length;

const commandsBody = z
  .array(z.object({ phrase, action: z.enum(COMMAND_ACTIONS) }))
  .max(MAX_COMMANDS)
  .refine(unique);

/** A kept dictionary, which may still hold `stop` and `call` phrases from when the voice had those commands. */
const keptBody = z
  .array(z.object({ phrase, action: z.enum([...COMMAND_ACTIONS, 'stop', 'call']) }))
  .max(MAX_COMMANDS)
  .refine(unique);

const assistantBody = z
  .object({ name: name.optional(), calling: name.optional(), commands: commandsBody.optional() })
  .refine((body) => body.name !== undefined || body.calling !== undefined || body.commands !== undefined);

/** Where the choices are kept (the wrapper's Store). */
export interface VoiceKeeper {
  language(): Language;
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

const NAME_KEY = 'assistant-name';
const CALLING_KEY = 'assistant-calling';
const COMMANDS_KEY = 'voice-commands';
/** Set once a dictionary kept before `clear` existed has been given the default clear phrases. */
const CLEARS_KEY = 'voice-commands-clear';

/** The default dictionary: the clear phrases. */
export function defaultCommands(): VoiceCommand[] {
  return DEFAULT_CLEARS.map((each) => ({ phrase: each, action: 'clear' }));
}

export class VoiceCommands {
  readonly #keep: VoiceKeeper;

  constructor(keep: VoiceKeeper) {
    this.#keep = keep;
  }

  assistant(): Assistant {
    const name = this.#keep.setting(NAME_KEY) ?? DEFAULT_NAME;
    return { name, calling: this.#keep.setting(CALLING_KEY) ?? callingOf(name, this.#keep) };
  }

  /** The dictionary: the owner's, or the defaults until they change it. */
  commands(): VoiceCommand[] {
    const kept = this.#keep.setting(COMMANDS_KEY);
    if (kept !== null) {
      const parsed = keptBody.safeParse(safeJson(kept));
      if (parsed.success) return this.#withClears(this.#onlyClears(parsed.data));
      console.error('[jarvis] the voice commands could not be read; using the defaults');
    }
    return defaultCommands();
  }

  /** The stop and call phrases of a dictionary kept when the voice had those commands, dropped and kept that way. */
  #onlyClears(kept: z.infer<typeof keptBody>): VoiceCommand[] {
    const commands = kept.filter((command): command is VoiceCommand => command.action === 'clear');
    if (commands.length !== kept.length) this.#keep.setSetting(COMMANDS_KEY, JSON.stringify(commands));
    return commands;
  }

  /**
   * A dictionary the owner kept before the voice could clear the conversation gets the default clear phrases, once
   * (those it already uses for something else stay as they are). After that it is theirs to change.
   */
  #withClears(commands: VoiceCommand[]): VoiceCommand[] {
    if (this.#keep.setting(CLEARS_KEY) !== null) return commands;
    const taken = new Set(commands.map((command) => normalizePhrase(command.phrase)));
    const added = DEFAULT_CLEARS.filter((each) => !taken.has(normalizePhrase(each))).map((each): VoiceCommand => ({
      phrase: each,
      action: 'clear',
    }));
    const out = commands.some((command) => command.action === 'clear') ? commands : [...commands, ...added];
    if (out.length > MAX_COMMANDS) return commands;
    if (out !== commands) this.#keep.setSetting(COMMANDS_KEY, JSON.stringify(out));
    this.#keep.setSetting(CLEARS_KEY, '1');
    return out;
  }

  /** The ways the assistant is called (its calling, its name, the default name's spellings), taken off an answer. */
  calls(): string[] {
    const { name, calling } = this.assistant();
    return [...new Set([calling, name, ...(name === DEFAULT_NAME ? DEFAULT_CALLS : [])])];
  }

  setCommands(commands: VoiceCommand[]): void {
    this.#keep.setSetting(COMMANDS_KEY, JSON.stringify(commands));
    this.#keep.setSetting(CLEARS_KEY, '1');
  }

  /**
   * A new name or calling. A clear phrase the same as the new name or calling leaves the dictionary, so calling the
   * assistant never clears the conversation. `commands` is the dictionary to start from (the kept one unless a new
   * one comes with the name).
   */
  rename(next: Partial<Assistant>, commands: VoiceCommand[] = this.commands()): void {
    const before = this.assistant();
    const after: Assistant = {
      name: next.name ?? before.name,
      // A new name with no calling of its own is called by the name, unless the calling was set apart from it.
      calling:
        next.calling ??
        (next.name !== undefined && before.calling === callingOf(before.name, this.#keep) ? next.name : before.calling),
    };
    const identity = new Set([after.name, after.calling].map(normalizePhrase));
    this.#keep.setSetting(NAME_KEY, after.name);
    this.#keep.setSetting(CALLING_KEY, after.calling);
    this.setCommands(commands.filter((command) => !identity.has(normalizePhrase(command.phrase))));
  }
}

/** The calling a name has when the owner never set one apart from it. */
function callingOf(name: string, keep: VoiceKeeper): string {
  return name === DEFAULT_NAME ? DEFAULT_CALLING[keep.language()] : name;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** GET answers the name, the calling, the dictionary and its defaults; PUT changes any of them. */
export function voiceRoutes(voice: VoiceCommands): Hono {
  const app = new Hono();
  const answer = () => {
    const assistant = voice.assistant();
    return { ...assistant, commands: voice.commands(), defaults: defaultCommands(), actions: COMMAND_ACTIONS };
  };
  app.get('/', (c) => c.json(answer()));
  app.put('/', async (c) => {
    const body = assistantBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-assistant' }, 400);
    const { name, calling, commands } = body.data;
    if (name !== undefined || calling !== undefined) {
      const next = { ...(name !== undefined ? { name } : {}), ...(calling !== undefined ? { calling } : {}) };
      voice.rename(next, commands ?? voice.commands());
    } else if (commands !== undefined) voice.setCommands(commands);
    return c.json(answer());
  });
  return app;
}
