import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { isLanguage, type Language, LANGUAGES } from '../src/language.ts';
import { PERMISSION_MODES, type PermissionMode } from '../src/permission-mode.ts';
import { ALLOW, type FormValues, permissionOptions } from './answers.ts';
import type { AskField, AskRequest } from './events.ts';
import type { LanguageStore } from './language.ts';
import type { SetupRouteOptions } from './setup.ts';
import type { VoiceAnswer, VoiceCall } from './voice-calls.ts';
import type { Words } from './words/index.ts';

export const API_KEY_FIELD = 'api-key';

const METHODS = ['subscription', 'api-key'] as const;

export interface SetupToolsDeps {
  language: LanguageStore;
  voice(call: VoiceCall): Promise<VoiceAnswer>;
  languageChanged(language: Language): void;
  setup?: SetupRouteOptions;
  ask(request: AskRequest): Promise<string | null>;
  askForm(request: AskRequest): Promise<{ choice: string | null; values: FormValues }>;
  words(): Words;
}

export function registerSetupTools(server: McpServer, deps: SetupToolsDeps): void {
  const { language, setup } = deps;
  const claude = setup?.harness === 'claude-code' ? setup : undefined;

  server.registerTool(
    'settings_read',
    {
      title: "Read Jarvis's own settings",
      description: "Reads Jarvis's language, voice, sign-in and permission mode, with the choices for each.",
      inputSchema: {},
    },
    async () => {
      const now = language.language();
      const lines = [`Language: ${now} (choices: ${Object.keys(LANGUAGES).join(', ')})`];
      const voice = await deps.voice({ method: 'read', language: now });
      lines.push(...(voice.ok ? voiceLines(voice.result) : [`Voice: unknown (${voice.message})`]));
      if (claude) {
        const stored = await claude.keychain.stored();
        lines.push(
          `Sign-in: ${claude.setup.auth()} (choices: ${METHODS.join(', ')}; an API key is ${stored ? '' : 'not '}kept)`,
          `Permission mode: ${claude.setup.permissionMode()} (choices: ${PERMISSION_MODES.join(', ')})`,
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

  if (!claude) return;
  const { setup: chosen, keychain } = claude;

  const confirm = async (step: string, detail: string, fields?: AskField[]): Promise<FormValues | null> => {
    const w = deps.words();
    const request: AskRequest = { kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail };
    if (!fields) return (await deps.ask(request)) === ALLOW ? {} : null;
    const { choice, values } = await deps.askForm({ ...request, fields });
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
      const field: AskField = { id: API_KEY_FIELD, label: w.setup.apiKey, type: 'secret', required: true };
      const typed = await confirm(w.step.signIn(w.setup.apiKey), w.setup.apiKeyBilling, kept ? undefined : [field]);
      if (!typed) return notAllowed();
      if (!kept && !(await keychain.save(typed[API_KEY_FIELD] ?? ''))) {
        return failed('What was typed was not an Anthropic API key (sk-ant-…), so nothing changed.');
      }
      chosen.setAuth('api-key');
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

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

function notAllowed() {
  return failed('The user did not allow it, so nothing changed.');
}
