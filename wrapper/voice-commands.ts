// The assistant's name, how the owner calls it, and the voice's command dictionary: short phrases the voice acts on
// itself instead of sending them as words. Each entry is a phrase and what it does. `clear` starts the conversation
// over, as clearing it does (the talk so far is let go, POST /conversations/:id/clear); `call` is a way of calling it
// ("Jarvis, new conversation"), which never counts as words of a command and is taken off the front of an answer.
// No phrase stops the assistant: talking while it speaks cuts it off. The owner edits the dictionary in the
// settings window; until they do, it is the defaults below. The name and the calling are kept in the dictionary as `call`
// phrases, and moved with them when the owner renames the assistant (the first-run steps or the settings window).
// The voice reads all of it (GET /assistant); the harness tells the model the name with each message.
import { Hono } from 'hono';
import { z } from 'zod';

import type { Language } from '../src/language.ts';

export const COMMAND_ACTIONS = ['clear', 'call'] as const;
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

/** The ways the default name is called and heard. */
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

/** A kept dictionary, which may still hold `stop` phrases from when the voice had a stop command. */
const keptBody = z
  .array(z.object({ phrase, action: z.enum([...COMMAND_ACTIONS, 'stop']) }))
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

/** The default dictionary for an assistant: the clear phrases and the ways it is called. */
export function defaultCommands(assistant: Assistant): VoiceCommand[] {
  const calls = assistant.name === DEFAULT_NAME ? [...DEFAULT_CALLS] : [];
  const clears: VoiceCommand[] = DEFAULT_CLEARS.map((each) => ({ phrase: each, action: 'clear' }));
  return withCalls([...clears, ...calls.map((each): VoiceCommand => ({ phrase: each, action: 'call' }))], assistant);
}

/**
 * The commands with the assistant's name and calling as `call` phrases, each once. A phrase that did something else
 * (a clear phrase the owner named the assistant) is a call now.
 */
function withCalls(commands: VoiceCommand[], assistant: Assistant): VoiceCommand[] {
  const identity = new Set([assistant.calling, assistant.name].map(normalizePhrase));
  const out = commands.filter((command) => command.action === 'call' || !identity.has(normalizePhrase(command.phrase)));
  for (const each of [assistant.calling, assistant.name]) {
    if (!out.some((command) => normalizePhrase(command.phrase) === normalizePhrase(each))) {
      out.push({ phrase: each, action: 'call' });
    }
  }
  return out;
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
      if (parsed.success) return this.#withClears(this.#withoutStops(parsed.data));
      console.error('[jarvis] the voice commands could not be read; using the defaults');
    }
    return defaultCommands(this.assistant());
  }

  /** The stop phrases of a dictionary kept when the voice had a stop command, dropped and kept that way. */
  #withoutStops(kept: z.infer<typeof keptBody>): VoiceCommand[] {
    const commands = kept.filter((command): command is VoiceCommand => command.action !== 'stop');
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

  /** The phrases that call the assistant, for taking off the front of an answer. */
  calls(): string[] {
    return this.commands()
      .filter((command) => command.action === 'call')
      .map((command) => command.phrase);
  }

  setCommands(commands: VoiceCommand[]): void {
    this.#keep.setSetting(COMMANDS_KEY, JSON.stringify(commands));
    this.#keep.setSetting(CLEARS_KEY, '1');
  }

  /**
   * A new name or calling. The old ones leave the dictionary and the new ones take their place (the default name's
   * other spellings leave with it), so the assistant answers to what the owner calls it now. `commands` is the
   * dictionary to start from (the kept one unless a new one comes with the name). False, and nothing kept, when the
   * dictionary has no room left for the new name and calling.
   */
  rename(next: Partial<Assistant>, commands: VoiceCommand[] = this.commands()): boolean {
    const before = this.assistant();
    const after: Assistant = {
      name: next.name ?? before.name,
      // A new name with no calling of its own is called by the name, unless the calling was set apart from it.
      calling:
        next.calling ??
        (next.name !== undefined && before.calling === callingOf(before.name, this.#keep) ? next.name : before.calling),
    };
    const old = new Set(
      [
        before.name,
        before.calling,
        ...(before.name === DEFAULT_NAME && after.name !== DEFAULT_NAME ? DEFAULT_CALLS : []),
      ].map(normalizePhrase),
    );
    const kept = commands.filter((command) => command.action !== 'call' || !old.has(normalizePhrase(command.phrase)));
    // A phrase now meant for the name leaves whatever it did before.
    const freed = kept.filter(
      (command) =>
        normalizePhrase(command.phrase) !== normalizePhrase(after.name) &&
        normalizePhrase(command.phrase) !== normalizePhrase(after.calling),
    );
    const out = withCalls(freed, after);
    if (out.length > MAX_COMMANDS) return false;
    this.#keep.setSetting(NAME_KEY, after.name);
    this.#keep.setSetting(CALLING_KEY, after.calling);
    this.setCommands(out);
    return true;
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
    return { ...assistant, commands: voice.commands(), defaults: defaultCommands(assistant), actions: COMMAND_ACTIONS };
  };
  app.get('/', (c) => c.json(answer()));
  app.put('/', async (c) => {
    const body = assistantBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-assistant' }, 400);
    const { name, calling, commands } = body.data;
    if (name !== undefined || calling !== undefined) {
      const next = { ...(name !== undefined ? { name } : {}), ...(calling !== undefined ? { calling } : {}) };
      if (!voice.rename(next, commands ?? voice.commands())) return c.json({ error: 'too-many-commands' }, 400);
    } else if (commands !== undefined) voice.setCommands(commands);
    return c.json(answer());
  });
  return app;
}
