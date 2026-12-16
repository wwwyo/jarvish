import { Hono } from 'hono';
import { z } from 'zod';

import { COMMAND_MODEL_IDS, COMMAND_MODELS, type CommandModel } from '../src/command-model.ts';
import {
  checkCommands,
  type Command,
  COMMAND_LIST,
  commandTarget,
  CUSTOM_KINDS,
  MAX_COMMANDS,
  SEND_ID,
  SEND_KEY_LABELS,
  SEND_KEYS,
} from '../src/commands.ts';
import { DICTATION_KEY, HELD_KEYS, type HeldKey, MAX_HELD_KEYS } from '../src/dictation-key.ts';
import { type Effort, EFFORTS } from '../src/effort.ts';
import { IDLE_MINUTES, type IdleMinutes } from '../src/idle.ts';
import { type Language, LANGUAGES } from '../src/language.ts';
import { PERMISSION_MODES, type PermissionMode } from '../src/permission-mode.ts';
import { type Always, ALWAYS_LIST, type AlwaysItem, checkAlwaysList, MAX_ALWAYS, MAX_SOUL } from './always.ts';
import { type Assistant, ASSISTANT_NAME, type AssistantNames, MAX_NAME } from './assistant.ts';
import type { ModelChoices } from './conversations.ts';
import { checkRepo, type DebugSettings } from './debug.ts';
import type { LanguageStore } from './language.ts';
import { DREAM_HOURS, Refused } from './memory/dreamer.ts';
import type { MemorySetup } from './memory/routes.ts';
import { MAX_CARRIED, PLUGIN_ID } from './plugins.ts';
import type { SetupRouteOptions } from './setup.ts';
import type { Words } from './words/index.ts';

export const SETTING_KEYS = [
  'assistant',
  'language',
  'idle_minutes',
  'dictation',
  'dictation_key',
  'commands',
  'command_model',
  'model',
  'effort',
  'permission_mode',
  'soul',
  'always_load',
  'carried_plugins',
  'memory_folder',
  'dream_hour',
  'debug',
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];

export function isSettingKey(value: unknown): value is SettingKey {
  return SETTING_KEYS.some((key) => key === value);
}

export interface DebugValue {
  on: boolean;
  repo: string | null;
}

export interface SettingValues {
  assistant: Assistant;
  language: Language;
  idle_minutes: IdleMinutes;
  dictation: boolean;
  dictation_key: HeldKey[];
  commands: Command[];
  command_model: CommandModel;
  model: string | null;
  effort: Effort | null;
  permission_mode: PermissionMode;
  soul: string | null;
  always_load: AlwaysItem[];
  carried_plugins: string[];
  memory_folder: string;
  dream_hour: number | null;
  debug: DebugValue;
}

export interface SettingChanges {
  assistant: Partial<Assistant>;
  language: Language;
  idle_minutes: IdleMinutes;
  dictation: boolean;
  dictation_key: HeldKey[];
  commands: Command[];
  command_model: CommandModel;
  model: string | null;
  effort: Effort | null;
  permission_mode: PermissionMode;
  soul: string;
  always_load: AlwaysItem[];
  carried_plugins: string[];
  memory_folder: string;
  dream_hour: number | null;
  debug: { on?: boolean; repo?: string };
}

export interface Refusal {
  error: string;
  status: 400 | 409 | 500;
}

export interface SettingEntry<K extends SettingKey> {
  value: z.ZodType<SettingChanges[K]>;
  choices: string;
  read(): SettingValues[K];
  write(value: SettingChanges[K], w: Words): Refusal | null | Promise<Refusal | null>;
  bad?(input: unknown, w: Words): string;
  ask?(value: SettingChanges[K], w: Words): { step: string; detail: string };
  applied?: string;
}

export type Ledger = { [K in SettingKey]: SettingEntry<K> | 'absent' };

export interface SettingModels {
  read(): ModelChoices;
  setModel(model: string | null): Promise<boolean>;
  setEffort(effort: Effort | null): Promise<boolean>;
  offersEffort: boolean;
}

export interface LedgerDeps {
  language: LanguageStore;
  assistant?: AssistantNames;
  setup?: Pick<SetupRouteOptions, 'setup' | 'harness' | 'plugins'>;
  models?: SettingModels;
  always?: Always;
  memory?: MemorySetup;
  debug?: DebugSettings;
}

const RESTARTS = 'from the next message (Claude Code restarts and the conversation carries on).';
const NEXT_MESSAGE = 'from the next message.';

const nonEmpty = <T extends string>(values: readonly T[]) => values as readonly [T, ...T[]];

export function ledger(deps: LedgerDeps): Ledger {
  const { language, assistant, setup, models, always, memory, debug } = deps;
  const claude = setup?.harness === 'claude-code' ? setup : undefined;
  const plugins = claude?.plugins;
  const owned = plugins?.owned().map((plugin) => plugin.id) ?? [];
  const modelIds = models?.read().choices.map((choice) => choice.id) ?? [];

  return {
    assistant: assistant
      ? {
          value: z
            .object({ name: ASSISTANT_NAME.optional(), calling: ASSISTANT_NAME.optional() })
            .strict()
            .refine((change) => change.name !== undefined || change.calling !== undefined),
          choices: `name and calling, 1 to ${MAX_NAME} characters each; give either (the calling follows a new name while it was the same)`,
          read: () => assistant.assistant(),
          write: (change) => {
            assistant.rename({
              ...(change.name !== undefined ? { name: change.name } : {}),
              ...(change.calling !== undefined ? { calling: change.calling } : {}),
            });
            return null;
          },
        }
      : 'absent',
    language: {
      value: z.enum(nonEmpty(Object.keys(LANGUAGES) as Language[])),
      choices: Object.entries(LANGUAGES)
        .map(([code, name]) => `${code} (${name})`)
        .join(', '),
      read: () => language.language(),
      write: (picked) => {
        language.setLanguage(picked);
        return null;
      },
    },
    idle_minutes: setup
      ? {
          value: z.literal(IDLE_MINUTES),
          choices: `${IDLE_MINUTES.filter((minutes) => minutes > 0).join(', ')}, or 0 for never`,
          read: () => setup.setup.idleMinutes(),
          write: (minutes) => {
            setup.setup.setIdleMinutes(minutes);
            return null;
          },
        }
      : 'absent',
    dictation: setup
      ? {
          value: z.boolean(),
          choices:
            'true (what the user says while holding the dictation_key is typed wherever the keyboard focus is) or false',
          read: () => setup.setup.dictation(),
          write: (on) => {
            setup.setup.setDictation(on);
            return null;
          },
          applied: 'from the next time the user speaks.',
        }
      : 'absent',
    dictation_key: setup
      ? {
          value: DICTATION_KEY,
          choices: `the modifier keys held together to dictate, 1 to ${MAX_HELD_KEYS} of ${HELD_KEYS.join(', ')} (KeyboardEvent.code names)`,
          read: () => setup.setup.dictationKey(),
          write: (keys) => {
            setup.setup.setDictationKey(keys);
            return null;
          },
          applied: 'at once.',
        }
      : 'absent',
    commands: setup
      ? {
          value: COMMAND_LIST,
          choices: `the whole list of dictation commands, up to ${MAX_COMMANDS}, each {id, name, description, on, action}; a unique name of one line; description says when to use it; action is {kind: "${CUSTOM_KINDS[0]}", url} (http or https), {kind: "${CUSTOM_KINDS[1]}", app} (its name in /Applications or its bundle id) or {kind: "${CUSTOM_KINDS[2]}", text} (one line typed into the field); a new command takes a new id of letters, digits, - or _; the built-in {id: "${SEND_ID}", action: {kind: "send", key}} stays, with key ${SEND_KEYS.join(' or ')}`,
          read: () => setup.setup.commands(language.language()),
          write: (commands) => {
            setup.setup.setCommands(commands);
            return null;
          },
          bad: (input, w) => {
            const checked = checkCommands(input);
            return w.commands.problems[checked.ok ? 'bad-list' : checked.problem];
          },
          ask: (commands, w) => ({ step: w.step.changeCommands, detail: commandLines(commands, w) }),
          applied: 'from the next time the user speaks.',
        }
      : 'absent',
    command_model: setup
      ? {
          value: z.enum(COMMAND_MODEL_IDS),
          choices: COMMAND_MODEL_IDS.map(
            (id) =>
              `${id} (${COMMAND_MODELS[id].name} by ${COMMAND_MODELS[id].maker}, key in the secret ${COMMAND_MODELS[id].key})`,
          ).join(', '),
          read: () => setup.setup.commandModel(),
          write: (model) => {
            setup.setup.setCommandModel(model);
            return null;
          },
          applied: 'from the next time the user speaks.',
        }
      : 'absent',
    model:
      models && modelIds.length > 0
        ? {
            value: z.enum(nonEmpty(modelIds)).nullable(),
            choices: `null for ${models.read().defaultLabel}, ${modelIds.join(', ')}`,
            read: () => models.read().selected,
            write: async (model) => ((await models.setModel(model)) ? null : { error: 'no-such-model', status: 409 }),
            applied: NEXT_MESSAGE,
          }
        : 'absent',
    effort:
      models?.offersEffort === true
        ? {
            value: z.enum(EFFORTS).nullable(),
            choices: effortChoices(models.read()),
            read: () => models.read().effort,
            write: async (effort) =>
              (await models.setEffort(effort))
                ? null
                : { error: `This model does not take that effort: ${effortChoices(models.read())}`, status: 409 },
            applied: NEXT_MESSAGE,
          }
        : 'absent',
    permission_mode: claude
      ? {
          value: z.enum(PERMISSION_MODES),
          choices: PERMISSION_MODES.join(', '),
          read: () => claude.setup.permissionMode(),
          write: (mode) => {
            claude.setup.setPermissionMode(mode);
            return null;
          },
          ask: (mode, w) => {
            const name = w.setup.modes[mode] ?? mode;
            return {
              step: w.step.permissionMode(name),
              detail: mode === 'bypassPermissions' ? w.setup.neverAskWarning : name,
            };
          },
          applied: RESTARTS,
        }
      : 'absent',
    soul: always
      ? {
          value: z.string().max(MAX_SOUL),
          choices: `the whole text of SOUL.md, up to ${MAX_SOUL} characters`,
          read: () => always.soulText(),
          write: (text, w) => (always.writeSoul(text) ? null : { error: w.always.soulNotKept, status: 500 }),
          bad: (_input, w) => w.always.soulTooLong(MAX_SOUL),
          ask: (text, w) => ({ step: w.step.rewriteSoul, detail: shortened(text, 600) }),
          applied: NEXT_MESSAGE,
        }
      : 'absent',
    always_load: always
      ? {
          value: ALWAYS_LIST,
          choices: `up to ${MAX_ALWAYS} resources of the added MCP servers, each {server, uri}; the whole list`,
          read: () => always.list.read().items,
          write: (items) => {
            always.list.write(items);
            return null;
          },
          bad: (input, w) => {
            const checked = checkAlwaysList(input, w);
            return typeof checked === 'string' ? checked : w.always.badList(MAX_ALWAYS);
          },
          ask: (items, w) => ({
            step: w.step.alwaysLoad,
            detail: items.length > 0 ? items.map((item) => w.always.entry(item)).join('\n') : w.setup.nothing,
          }),
          applied: NEXT_MESSAGE,
        }
      : 'absent',
    carried_plugins: plugins
      ? {
          value: z
            .array(owned.length > 0 ? z.enum(nonEmpty(owned)) : z.string().regex(PLUGIN_ID))
            .max(owned.length > 0 ? MAX_CARRIED : 0),
          choices: `the user's own Claude Code plugins to carry, the whole list: ${owned.join(', ') || 'none installed'}`,
          read: () =>
            plugins
              .view()
              .owned.filter((plugin) => plugin.on)
              .map((plugin) => plugin.id),
          write: (carried) => {
            plugins.set({ carried });
            return null;
          },
          ask: (carried, w) => ({
            step: w.step.carryPlugins,
            detail: [carried.length > 0 ? carried.join(', ') : w.setup.nothing, w.setup.pluginsCarry].join('\n'),
          }),
          applied: RESTARTS,
        }
      : 'absent',
    memory_folder: memory
      ? {
          value: z.string().trim().min(1).max(4_096),
          choices: 'an absolute folder (~ for the home); not while the memory dreams',
          read: () => memory.memory.dir,
          write: (dir) => {
            try {
              memory.dreamer.moveTo(dir);
            } catch (error) {
              if (!(error instanceof Refused)) throw error;
              console.error(`[jarvis] memory: ${error.message}`);
              return { error: error.reason, status: 409 };
            }
            return null;
          },
          ask: (dir, w) => ({ step: w.step.moveMemory(dir), detail: w.setup.memoryMoves }),
        }
      : 'absent',
    dream_hour: memory
      ? {
          value: z
            .number()
            .int()
            .min(0)
            .max(23)
            .refine((hour) => DREAM_HOURS.includes(hour))
            .nullable(),
          choices: '0 to 23 (the hour of the day), or null for never',
          read: () => memory.dreamer.hour(),
          write: (hour) => {
            memory.dreamer.setHour(hour);
            return null;
          },
        }
      : 'absent',
    debug: debug
      ? {
          value: z
            .object({ on: z.boolean().optional(), repo: z.string().trim().min(1).max(1_000).optional() })
            .strict()
            .refine((change) => change.on !== undefined || change.repo !== undefined),
          choices: 'on (true or false) and repo, the absolute path of a jarvish checkout; give either',
          read: () => ({ on: debug.on(), repo: debug.repo() }),
          write: (change) => {
            if (change.repo !== undefined) {
              const problem = checkRepo(change.repo);
              if (problem) return { error: problem, status: 400 };
              debug.setRepo(change.repo);
            }
            if (change.on !== undefined) debug.setOn(change.on);
            return null;
          },
          ask: (change, w) => ({
            step: w.step.debug(change.on, change.repo),
            detail: change.on === undefined ? w.setup.debugRepo : change.on ? w.setup.debugOn : w.setup.debugOff,
          }),
          applied: 'from the next message.',
        }
      : 'absent',
  };
}

function effortChoices(now: ModelChoices): string {
  return now.efforts.length > 0 ? `null for the default, ${now.efforts.join(', ')}` : 'none for this model';
}

function commandLines(commands: Command[], w: Words): string {
  return commands
    .map((command) => {
      const target =
        command.action.kind === 'send' ? SEND_KEY_LABELS[command.action.key] : commandTarget(command.action);
      const line = w.commands.entry(command.name, target ?? '');
      return command.on ? line : w.commands.off(line);
    })
    .join('\n');
}

function shortened(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export type Present = { [K in SettingKey]: { key: K; entry: SettingEntry<K> } }[SettingKey];

export function present(settings: Ledger): Present[] {
  return SETTING_KEYS.flatMap((key) => {
    const entry = settings[key];
    return entry === 'absent' ? [] : [{ key, entry } as Present];
  });
}

export function settingValues(settings: Ledger): Partial<SettingValues> {
  return Object.fromEntries(present(settings).map(({ key, entry }) => [key, entry.read()]));
}

export function settingLines(settings: Ledger): string[] {
  return present(settings).map(
    ({ key, entry }) => `${key}: ${JSON.stringify(entry.read())} (choices: ${entry.choices})`,
  );
}

export type Parsed<K extends SettingKey> =
  { ok: true; value: SettingChanges[K] } | { ok: false; refusal: Refusal & { status: 400 } };

export function parseSetting<K extends SettingKey>(entry: SettingEntry<K>, input: unknown, w: Words): Parsed<K> {
  const parsed = entry.value.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, refusal: { error: entry.bad?.(input, w) ?? 'bad-value', status: 400 } };
}

export async function writeSetting<K extends SettingKey>(
  entry: SettingEntry<K>,
  value: SettingChanges[K],
  w: Words,
): Promise<Refusal | null> {
  return await entry.write(value, w);
}

export interface LedgerRouteOptions {
  ledger(): Ledger;
  words(): Words;
  changed(key: SettingKey): void;
}

export function ledgerRoutes({ ledger: now, words, changed }: LedgerRouteOptions): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(settingValues(now())));
  app.put('/:key', async (c) => {
    const key = c.req.param('key');
    if (!isSettingKey(key)) return c.json({ error: 'no-such-setting' }, 404);
    return c.json(...(await putSetting(now(), key, await c.req.json().catch(() => undefined), words(), changed)));
  });
  return app;
}

async function putSetting<K extends SettingKey>(
  settings: Ledger,
  key: K,
  body: unknown,
  w: Words,
  changed: (key: SettingKey) => void,
): Promise<[{ value: SettingValues[K] } | { error: string }, 200 | 400 | 404 | 409 | 500]> {
  const entry: SettingEntry<K> | 'absent' = settings[key];
  if (entry === 'absent') return [{ error: 'no-such-setting' }, 404];
  const input = body && typeof body === 'object' && 'value' in body ? body.value : undefined;
  const parsed = parseSetting(entry, input, w);
  if (!parsed.ok) return [{ error: parsed.refusal.error }, 400];
  const refused = await writeSetting(entry, parsed.value, w);
  if (refused) return [{ error: refused.error }, refused.status];
  changed(key);
  return [{ value: entry.read() }, 200];
}
