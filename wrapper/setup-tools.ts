import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { APP_SETTING_KEYS, type AppSettingChange, type AppSettingKey } from '../src/app-settings.ts';
import { ALLOW, ALWAYS, DENY, type FormValues, permissionOptions } from './answers.ts';
import { APP_ENTRIES, type AppEntry, appSettingLines, type CallApp } from './app-calls.ts';
import type { OutsideRule } from './claude-code/outside-commands.ts';
import { MAX_HOSTS, NETWORK_HOST } from './claude-code/sandbox.ts';
import type { ActionField, ActionRequest } from './events.ts';
import { type AfterForm, STANDING } from './forms.ts';
import {
  type Ledger,
  parseSetting,
  present,
  type SettingEntry,
  type SettingKey,
  settingLines,
  writeSetting,
} from './setting-ledger.ts';
import type { SetupRouteOptions } from './setup.ts';
import type { VisualRead } from './visual-fetch.ts';
import { en, type Words } from './words/index.ts';

export const API_KEY_FIELD = 'api-key';

const METHODS = ['subscription', 'api-key'] as const;

const ALLOWED_KINDS = ['host', 'command', 'visual_read'] as const;

export interface SetupToolsDeps {
  settings: Ledger;
  changed(key: SettingKey): void;
  app?: CallApp;
  setup?: SetupRouteOptions;
  action(request: ActionRequest): Promise<string | null>;
  actionForm(
    request: ActionRequest,
    after?: AfterForm,
  ): Promise<{ choice: string | null; values: FormValues; standing?: true }>;
  words(): Words;
}

export function registerSetupTools(server: McpServer, deps: SetupToolsDeps): void {
  const { settings, setup } = deps;
  const claude = setup?.harness === 'claude-code' ? setup : undefined;
  const entries = present(settings);

  server.registerTool(
    'settings_read',
    {
      title: "Read Jarvis's own settings",
      description: "Reads each of Jarvis's settings with its value and choices, and what is always allowed.",
      inputSchema: {},
    },
    async () => {
      const lines = settingLines(settings);
      if (deps.app) lines.push(...(await appLines(deps.app)));
      if (claude) {
        const stored = await claude.keychain.stored();
        lines.push(
          `Sign-in: ${claude.setup.auth()} (choices: ${METHODS.join(', ')}; an API key is ${stored ? '' : 'not '}kept)`,
          hostsLine(claude.setup.networkHosts()),
          commandsLine(claude.setup.outsideCommands()),
        );
      }
      if (setup) lines.push(readsLine(setup.setup.visualReads.items()));
      return text(lines.join('\n'));
    },
  );

  const appKeys: readonly AppSettingKey[] = deps.app ? APP_SETTING_KEYS : [];
  const [first, ...rest] = [
    ...entries.map(({ key, entry }) => z.object({ key: z.literal(key), value: entry.value as z.ZodType })),
    ...appKeys.map((key) => z.object({ key: z.literal(key), value: APP_ENTRIES[key].value as z.ZodType })),
  ];
  if (first) {
    server.registerTool(
      'setting_set',
      {
        title: "Change one of Jarvis's settings",
        description: "Changes one of Jarvis's settings; settings_read shows each with its choices.",
        inputSchema: { setting: z.discriminatedUnion('key', [first, ...rest]) },
      },
      async ({ setting }) => {
        const found = entries.find(({ key }) => key === setting.key);
        if (found) return changeSetting(found, setting.value, deps);
        const appKey = appKeys.find((key) => key === setting.key);
        if (appKey && deps.app) return changeAppSetting(appKey, setting.value, deps.app, deps);
        return failed(`There is no setting "${setting.key}".`);
      },
    );
  }

  if (setup) {
    server.registerTool(
      'allowed_remove',
      {
        title: 'Take something out of what is always allowed',
        description: 'Takes a host, a command or a visual read out of what is always allowed.',
        inputSchema: {
          kind: z.enum(ALLOWED_KINDS),
          host: z.string().optional().describe('For host and visual_read'),
          command: z.string().optional().describe('For command, as settings_read shows it'),
          visual: z.string().optional().describe("For visual_read, the visual's id"),
        },
      },
      async (input) => removeAllowed(setup, input),
    );
  }

  if (!claude) return;
  const { setup: chosen, keychain } = claude;

  const confirm = async (
    step: string,
    detail: string,
    fields?: ActionField[],
  ): Promise<FormValues | null | typeof STANDING> => {
    const w = deps.words();
    const request: ActionRequest = { kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail };
    if (!fields) return (await deps.action(request)) === ALLOW ? {} : null;
    const { choice, values, standing } = await deps.actionForm({ ...request, fields }, { kind: 'api-key' });
    if (standing) return STANDING;
    return choice === ALLOW ? values : null;
  };

  server.registerTool(
    'sign_in_set',
    {
      title: 'Change how Claude Code signs in',
      description: 'Switches Claude Code between the Claude subscription and an Anthropic API key.',
      inputSchema: { method: z.enum(METHODS) },
    },
    async ({ method }) => {
      if (chosen.auth() === method) return text(`It already signs in with ${method}.`);
      const w = deps.words();
      if (method === 'subscription') {
        if (!(await confirm(w.step.signIn(w.setup.subscription), w.setup.subscription))) return notAllowed();
        chosen.setAuth('subscription');
        return text(`Claude Code signs in with the subscription ${APPLIED}`);
      }
      if (!keychain.available) return failed('An API key needs the macOS Keychain, so it works only on a Mac.');
      const kept = await keychain.stored();
      const field: ActionField = { id: API_KEY_FIELD, label: w.setup.apiKey, type: 'secret', required: true };
      const typed = await confirm(w.step.signIn(w.setup.apiKey), w.setup.apiKeyBilling, kept ? undefined : [field]);
      if (typed === STANDING) return text(STANDING);
      if (!typed) return notAllowed();
      if (!kept && !(await finishApiKey(claude, typed))) {
        return failed('What was typed was not an Anthropic API key (sk-ant-…), so nothing changed.');
      }
      if (kept) chosen.setAuth('api-key');
      return text(`Claude Code signs in with the API key ${APPLIED}`);
    },
  );

  server.registerTool(
    'api_key_remove',
    {
      title: 'Remove the Anthropic API key',
      description: 'Removes the API key from the Keychain and signs in with the subscription.',
      inputSchema: {},
    },
    async () => {
      if (!(await keychain.stored())) return failed('No API key is kept.');
      const w = deps.words();
      if (!(await confirm(w.step.removeApiKey, w.setup.subscription))) return notAllowed();
      if (!(await keychain.remove())) return failed('The key could not be removed from the Keychain.');
      if (chosen.auth() === 'api-key') chosen.setAuth('subscription');
      return text(`Removed the API key. Claude Code signs in with the subscription ${APPLIED}`);
    },
  );

  server.registerTool(
    'network_allow',
    {
      title: "Let Jarvis's commands reach a host",
      description: 'Asks the user to let commands in the sandbox reach a host.',
      inputSchema: { host: NETWORK_HOST.describe('A domain, or *.domain for every name under it') },
    },
    async ({ host }) => {
      if (chosen.networkHosts().includes(host)) return text(`${host} is already allowed.`);
      if (chosen.networkHosts().length >= MAX_HOSTS) {
        return failed(`${MAX_HOSTS} hosts are allowed already; the user can remove one in the settings window.`);
      }
      const w = deps.words();
      const choice = await deps.action({
        kind: 'permission',
        question: w.ask(w.step.allowHost(host)),
        options: [
          { id: ALWAYS, label: w.alwaysAllow },
          { id: DENY, label: w.deny },
        ],
        detail: w.setup.hostKept,
      });
      if (choice !== ALWAYS) return notAllowed();
      chosen.allowHost(host);
      return text(`Commands in the sandbox can reach ${host} from the next command on, in work already running too.`);
    },
  );
}

function hostsLine(hosts: readonly string[]): string {
  return `Hosts commands in the sandbox may reach: ${hosts.join(', ') || 'none'}`;
}

const APPLIED = 'from the next message (Claude Code restarts and the conversation carries on).';

function commandsLine(rules: readonly OutsideRule[]): string {
  return `Commands always allowed outside the sandbox: ${rules.map(commandShown).join(', ') || 'none'}`;
}

function commandShown(rule: OutsideRule): string {
  return rule.more ? `${rule.command} …` : rule.command;
}

function readsLine(reads: readonly VisualRead[]): string {
  return `Visuals always allowed to read: ${
    reads.map((read) => `"${read.title}" (visual ${read.visual}) from ${read.host}`).join(', ') || 'none'
  }`;
}

async function changeSetting(
  { key, entry }: { key: SettingKey; entry: SettingEntry<SettingKey> },
  input: unknown,
  deps: SetupToolsDeps,
) {
  const parsed = parseSetting(entry, input, en);
  if (!parsed.ok) return failed(`${parsed.refusal.error} for ${key}. Its choices: ${entry.choices}`);
  const before = JSON.stringify(entry.read());
  const same = before === JSON.stringify(parsed.value);
  if (same && entry.ask) return text(`${key} is already ${before}.`);
  if (entry.ask) {
    const w = deps.words();
    const { step, detail } = entry.ask(parsed.value, w);
    const request: ActionRequest = { kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail };
    if ((await deps.action(request)) !== ALLOW) return notAllowed();
  }
  const refused = await writeSetting(entry, parsed.value, en);
  if (refused) return failed(`${key} did not change: ${refused.error}`);
  if (same) return text(`${key} is already ${before}.`);
  deps.changed(key);
  return text(`${key} is ${JSON.stringify(entry.read())} ${entry.applied ?? 'from now on.'}`);
}

async function appLines(app: CallApp): Promise<string[]> {
  const reply = await app({ method: 'read' });
  if (reply.ok) return appSettingLines(reply.now);
  return [`${APP_SETTING_KEYS.join(', ')}: unavailable, they live in the app (${reply.message})`];
}

async function changeAppSetting(key: AppSettingKey, input: unknown, app: CallApp, deps: SetupToolsDeps) {
  const entry: AppEntry<AppSettingKey> = APP_ENTRIES[key];
  const parsed = entry.value.safeParse(input);
  if (!parsed.success)
    return failed(
      `bad-value for ${key}. Its value is ${key === 'transcription_model' ? 'a model id' : 'true or false'}; settings_read shows its choices.`,
    );
  const setting = { key, value: parsed.data } as AppSettingChange;
  if (entry.ask) {
    const before = await app({ method: 'read' });
    if (!before.ok) return failed(`${key} did not change: ${before.message}`);
    if (before.now.values[key] === setting.value) return text(`${key} is already ${JSON.stringify(setting.value)}.`);
    const w = deps.words();
    const { step, detail } = entry.ask(setting.value as never, w);
    const request: ActionRequest = { kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail };
    if ((await deps.action(request)) !== ALLOW) return notAllowed();
  }
  const reply = await app({ method: 'set', setting });
  if (!reply.ok) return failed(`${key} did not change: ${reply.message}`);
  return text(`${key} is ${JSON.stringify(reply.now.values[key])} ${entry.applied}`);
}

async function removeAllowed(
  { setup, harness }: SetupRouteOptions,
  input: { kind: (typeof ALLOWED_KINDS)[number]; host?: string; command?: string; visual?: string },
) {
  if (input.kind === 'visual_read') {
    const reads = setup.visualReads.items();
    const read = reads.find((each) => each.visual === input.visual && each.host === input.host);
    if (!read) return failed(`No such visual read is always allowed. ${readsLine(reads)}`);
    setup.visualReads.remove(read);
    return text(`"${read.title}" asks again before it reads from ${read.host}.`);
  }
  if (harness !== 'claude-code') return failed('Only Claude Code runs commands, so there is nothing of that kind.');
  if (input.kind === 'host') {
    const host = NETWORK_HOST.safeParse(input.host);
    if (!host.success || !setup.removeHost(host.data)) {
      return failed(`${input.host ?? 'That'} is not allowed. ${hostsLine(setup.networkHosts())}`);
    }
    return text(`Commands in the sandbox can no longer reach ${host.data}, from the next command on.`);
  }
  const rules = setup.outsideCommands();
  const matching = rules.filter((each) => commandShown(each) === input.command?.trim());
  if (matching.length === 0) return failed(`That command is not always allowed. ${commandsLine(rules)}`);
  for (const rule of matching) setup.removeOutsideCommand(rule);
  return text(`"${input.command?.trim()}" asks again before it runs outside the sandbox.`);
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

function notAllowed() {
  return failed('The user did not allow it, so nothing changed.');
}

export async function finishApiKey(
  { setup, keychain }: Pick<SetupRouteOptions, 'setup' | 'keychain'>,
  typed: FormValues,
): Promise<boolean> {
  if (!(await keychain.save(typed[API_KEY_FIELD] ?? ''))) return false;
  setup.setAuth('api-key');
  return true;
}
