import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type ActionField, type ActionRequest, ALLOW, type FormValues } from '@navie/shared/action.ts';
import { APP_SETTING_KEYS, type AppSettingChange, type AppSettingKey } from '@navie/shared/app-settings.ts';
import { z } from 'zod';

import { permissionOptions } from './answers.ts';
import { APP_ENTRIES, type AppEntry, appSettingLines, type CallApp } from './app-calls.ts';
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
import { en, type Words } from './words/index.ts';

export const API_KEY_FIELD = 'api-key';

const METHODS = ['subscription', 'api-key'] as const;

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
      title: "Read Navie's own settings",
      description: "Reads each of Navie's settings with its value and choices.",
      inputSchema: {},
    },
    async () => {
      const lines = settingLines(settings);
      if (deps.app) lines.push(...(await appLines(deps.app)));
      if (claude) {
        const stored = await claude.keychain.stored();
        lines.push(
          `Sign-in: ${claude.setup.auth()} (choices: ${METHODS.join(', ')}; an API key is ${stored ? '' : 'not '}kept)`,
        );
      }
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
        title: "Change one of Navie's settings",
        description: "Changes one of Navie's settings; settings_read shows each with its choices.",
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
}

const APPLIED = 'from the next message (Claude Code restarts and the conversation carries on).';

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
