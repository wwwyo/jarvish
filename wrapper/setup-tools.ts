import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { type Effort, EFFORTS } from '../src/effort.ts';
import { isLanguage, type Language, LANGUAGES } from '../src/language.ts';
import { PERMISSION_MODES, type PermissionMode } from '../src/permission-mode.ts';
import { ALLOW, ALWAYS, DENY, type FormValues, permissionOptions } from './answers.ts';
import { MAX_HOSTS, NETWORK_HOST } from './claude-code/sandbox.ts';
import type { ModelChoices } from './conversations.ts';
import type { ActionField, ActionRequest } from './events.ts';
import { type AfterForm, STANDING } from './forms.ts';
import type { LanguageStore } from './language.ts';
import type { SetupRouteOptions } from './setup.ts';
import type { VoiceAnswer, VoiceCall } from './voice-calls.ts';
import type { Words } from './words/index.ts';

export const API_KEY_FIELD = 'api-key';

const METHODS = ['subscription', 'api-key'] as const;

const DEFAULT_EFFORT = 'default';

export interface SetupToolsDeps {
  language: LanguageStore;
  voice(call: VoiceCall): Promise<VoiceAnswer>;
  languageChanged(language: Language): void;
  setup?: SetupRouteOptions;
  models?: { read(): ModelChoices; setEffort(effort: Effort | null): Promise<boolean> };
  action(request: ActionRequest): Promise<string | null>;
  actionForm(
    request: ActionRequest,
    after?: AfterForm,
  ): Promise<{ choice: string | null; values: FormValues; standing?: true }>;
  words(): Words;
}

export function registerSetupTools(server: McpServer, deps: SetupToolsDeps): void {
  const { language, setup, models } = deps;
  const claude = setup?.harness === 'claude-code' ? setup : undefined;

  server.registerTool(
    'settings_read',
    {
      title: "Read Jarvis's own settings",
      description: "Reads Jarvis's language, voice, effort, sign-in and permission mode, with the choices for each.",
      inputSchema: {},
    },
    async () => {
      const now = language.language();
      const lines = [`Language: ${now} (choices: ${Object.keys(LANGUAGES).join(', ')})`];
      const voice = await deps.voice({ method: 'read', language: now });
      lines.push(...(voice.ok ? voiceLines(voice.result) : [`Voice: unknown (${voice.message})`]));
      if (models) lines.push(effortLine(models.read()));
      if (claude) {
        const stored = await claude.keychain.stored();
        lines.push(
          `Sign-in: ${claude.setup.auth()} (choices: ${METHODS.join(', ')}; an API key is ${stored ? '' : 'not '}kept)`,
          `Permission mode: ${claude.setup.permissionMode()} (choices: ${PERMISSION_MODES.join(', ')})`,
          hostsLine(claude.setup.networkHosts()),
          `Commands always allowed outside the sandbox: ${
            claude.setup
              .outsideCommands()
              .map((rule) => (rule.more ? `${rule.command} …` : rule.command))
              .join(', ') || 'none'
          }`,
        );
      }
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'language_set',
    {
      title: 'Change the language',
      description: 'Changes the language Jarvis speaks and shows.',
      inputSchema: { language: z.enum(Object.keys(LANGUAGES) as [Language, ...Language[]]) },
    },
    async ({ language: picked }) => {
      if (!isLanguage(picked)) return failed(`Pass one of ${Object.keys(LANGUAGES).join(', ')}.`);
      language.setLanguage(picked);
      deps.languageChanged(picked);
      return text(`The language is ${picked} from now on.`);
    },
  );

  server.registerTool(
    'voice_set',
    {
      title: 'Change the speaking voice',
      description: 'Changes the engine or voice Jarvis speaks with.',
      inputSchema: { engine: z.string().optional(), voice: z.string().optional() },
    },
    async ({ engine, voice }) => {
      if (!engine && !voice) return failed('Pass an engine, a voice or both, as settings_read lists them.');
      const answer = await deps.voice({
        method: 'pick',
        language: language.language(),
        ...(engine ? { engine } : {}),
        ...(voice ? { voice } : {}),
      });
      if (!answer.ok) return failed(answer.message);
      return text(['Changed. Jarvis speaks with it from the next sentence.', ...voiceLines(answer.result)].join('\n'));
    },
  );

  if (models) {
    server.registerTool(
      'effort_set',
      {
        title: 'Change the effort',
        description: 'Changes how hard the model Jarvis talks with thinks before it answers.',
        inputSchema: { effort: z.enum([DEFAULT_EFFORT, ...EFFORTS]) },
      },
      async ({ effort }) => {
        const picked = effort === DEFAULT_EFFORT ? null : effort;
        if (!(await models.setEffort(picked))) {
          return failed(`This model does not take that effort. ${effortLine(models.read())}`);
        }
        return text(`The effort is ${effort} from the next message.`);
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

  server.registerTool(
    'permission_mode_set',
    {
      title: "Change Claude Code's permission mode",
      description: 'Changes when Claude Code asks before a step.',
      inputSchema: { mode: z.enum(PERMISSION_MODES) },
    },
    async ({ mode }) => {
      if (chosen.permissionMode() === mode) return text(`The permission mode is already ${mode}.`);
      const w = deps.words();
      const name = w.setup.modes[mode] ?? mode;
      const detail = mode === 'bypassPermissions' ? w.setup.neverAskWarning : name;
      if (!(await confirm(w.step.permissionMode(name), detail))) return notAllowed();
      chosen.setPermissionMode(mode as PermissionMode);
      return text(`The permission mode is ${mode} ${APPLIED}`);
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

  server.registerTool(
    'network_remove',
    {
      title: "Stop Jarvis's commands reaching a host",
      description: 'Takes a host out of those commands in the sandbox may reach.',
      inputSchema: { host: NETWORK_HOST },
    },
    async ({ host }) => {
      if (!chosen.removeHost(host)) return failed(`${host} is not allowed. ${hostsLine(chosen.networkHosts())}`);
      return text(`Commands in the sandbox can no longer reach ${host}, from the next command on.`);
    },
  );
}

function hostsLine(hosts: readonly string[]): string {
  return `Hosts commands in the sandbox may reach: ${hosts.join(', ') || 'none'}`;
}

const APPLIED = 'from the next message (Claude Code restarts and the conversation carries on).';

function voiceLines(now: {
  engine: string;
  voice: string | null;
  engines: { id: string; name: string; ready: boolean }[];
  voices: { id: string; name: string }[];
}): string[] {
  const engines = now.engines.map((engine) => `${engine.id} (${engine.name}${engine.ready ? '' : ', not downloaded'})`);
  const voices = now.voices.map((voice) => (voice.id === voice.name ? voice.id : `${voice.id} (${voice.name})`));
  return [
    `Voice: engine ${now.engine}, voice ${now.voice ?? 'the default'}`,
    `Engines: ${engines.join(', ') || 'none'}`,
    `Voices of ${now.engine}: ${voices.join(', ') || 'none'}`,
  ];
}

function effortLine(now: ModelChoices): string {
  if (now.efforts.length === 0) return 'Effort: the model has none to pick';
  const model = now.choices.find((choice) => choice.id === now.selected)?.label ?? now.defaultLabel;
  return `Effort: ${now.effort ?? DEFAULT_EFFORT} for ${model} (choices: ${[DEFAULT_EFFORT, ...now.efforts].join(', ')})`;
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
