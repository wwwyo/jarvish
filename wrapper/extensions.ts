import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { HEADER_NAME, onlyVariables, VARIABLE } from '../src/header-value.ts';
import { ALLOW, type FormValues, permissionOptions } from './answers.ts';
import type { ActionField, ActionRequest } from './events.ts';
import { type AfterForm, STANDING } from './forms.ts';
import { type McpOAuth, ownAuthorization, type Refusal } from './mcp-oauth.ts';
import { type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
import { PLUGIN_SERVER_NAME } from './plugins.ts';
import type { PluginServerRoutes } from './settings.ts';
import {
  dropVariable,
  keepVariable,
  type KeptVariable,
  MAX_VARIABLES,
  VARIABLE_NAME,
  type VariableSecrets,
  variableSecrets,
} from './variables.ts';
import { en, type Words } from './words/index.ts';

export interface McpServerEntry {
  name: string;
  type: 'http' | 'sse' | 'stdio';
  url?: string;
  headers?: Record<string, string>;
  secretHeaders?: string[];
  secretsAt?: number;
  command?: string;
  args?: string[];
  env?: string[];
  allowed?: string[];
  signedInAt?: number;
}

export interface Skill {
  name: string;
  description: string;
  body: string;
}

export interface Extensions {
  mcpServers: McpServerEntry[];
  plugins: string[];
  skills: Skill[];
  variables?: KeptVariable[];
}

export interface ExtensionsStore {
  extensions(): Extensions;
  setMcpServer(entry: McpServerEntry): void;
  removeMcpServer(name: string): boolean;
  addPlugin(path: string): void;
  removePlugin(path: string): boolean;
  setSkill(skill: Skill): void;
  removeSkill(name: string): boolean;
  setVariable(variable: KeptVariable): void;
  removeVariable(name: string): boolean;
}

export const RESERVED_SERVER = 'jarvis';
export const MAX_SERVERS = 30;
export const MAX_PLUGINS = 30;
export const MAX_SKILLS = 100;
export const ALL_TOOLS = '*';
const MAX_ALLOWED = 100;

export function runsWithoutAsking(entry: McpServerEntry, tool: string): boolean {
  return (entry.allowed ?? []).some((allowed) => allowed === ALL_TOOLS || allowed === tool);
}

function allowedText(allowed: readonly string[], w: Words): string {
  return allowed.includes(ALL_TOOLS) ? w.extensions.allTools : allowed.join(', ');
}
const MAX_SKILL_BODY = 20_000;
const SECRET_HEADER = /auth|token|key|secret|cookie|session|password/i;
const SECRET_NAME = /auth|token|key|secret|password/i;
const SECRET_FLAG = /^--?([A-Za-z0-9_-]+)(?:=(.*))?$/s;

const NEVER_PASSED = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDECODE']);

export function passesToServer(variable: string): boolean {
  return !NEVER_PASSED.has(variable) && !variable.startsWith('JARVIS_');
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// oxlint-disable-next-line jarvish/no-comments
/**
 * A query name with each %XX in the ASCII range decoded and a broken escape kept, so a name like
 * `api_%6B%65%79%ZZ` (which decodeURIComponent refuses) is still read as `api_key%ZZ`, as URLSearchParams reads it.
 */
function asciiEscapes(name: string): string {
  return name.replace(/%([0-7][0-9A-Fa-f])/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function keyWrittenOut(entry: { url?: string; args?: string[] }): string | null {
  for (const [, key, value] of (entry.url ?? '').matchAll(/[?&]([^=&#]+)=([^&#]*)/g)) {
    if (key && SECRET_NAME.test(asciiEscapes(key)) && !onlyVariables(decoded(value ?? ''))) return asciiEscapes(key);
  }
  const args = entry.args ?? [];
  for (const [index, arg] of args.entries()) {
    const flag = SECRET_FLAG.exec(arg);
    if (!flag?.[1] || !SECRET_NAME.test(flag[1])) continue;
    const next = args[index + 1];
    const value = flag[2] ?? (next?.startsWith('-') ? undefined : next);
    if (value !== undefined && !onlyVariables(value)) return arg.split('=')[0] ?? arg;
  }
  return null;
}

const name = (pattern: RegExp, max: number) => z.string().trim().min(1).max(max).regex(pattern, 'name');
const oneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\r\n\t]*$/, 'one line');
const serverName = name(/^[A-Za-z0-9_-]+$/, 40);
const skillName = name(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 64);
const variableName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'variable')
  .max(80);

const serverInput = z.object({
  name: serverName,
  type: z.enum(['http', 'sse', 'stdio']),
  url: oneLine(2000)
    .refine((value) => URL.canParse(value), 'url')
    .optional(),
  headers: z.record(z.string().regex(HEADER_NAME), oneLine(2000)).optional(),
  command: oneLine(500).optional(),
  args: z.array(oneLine(2000)).max(40).optional(),
  env: z.array(variableName).max(20).optional(),
});
const toolName = z
  .string()
  .trim()
  .regex(/^(?:\*|[A-Za-z0-9_.-]{1,128})$/, 'tool');
const toolInput = z.object({ server: serverName, tool: toolName });
const pluginInput = z.object({ path: oneLine(1000).refine(isAbsolute, 'absolute') });
const skillInput = z.object({
  name: skillName,
  description: oneLine(1024),
  body: z.string().min(1).max(MAX_SKILL_BODY),
});

export function checkMcpServer(input: unknown, w: Words): McpServerEntry | string {
  const say = w.extensions;
  const parsed = serverInput.safeParse(input);
  if (!parsed.success) return say.badServer;
  const entry = parsed.data;
  if (entry.name === RESERVED_SERVER) return say.reserved(RESERVED_SERVER);
  if (entry.type === 'stdio') {
    if (!entry.command) return say.stdioCommand;
    if (entry.url || entry.headers) return say.stdioNoUrl;
    return checkedVariables(w, {
      name: entry.name,
      type: 'stdio',
      command: entry.command,
      args: entry.args ?? [],
      env: entry.env ?? [],
    });
  }
  if (!entry.url) return say.needsUrl(entry.type);
  if (!/^https?:\/\//.test(entry.url)) return say.urlScheme;
  const url = new URL(entry.url);
  if (url.username || url.password) return say.noLoginInUrl;
  if (entry.command || entry.args || entry.env) return say.noCommand(entry.type);
  for (const [header, value] of Object.entries(entry.headers ?? {})) {
    if (SECRET_HEADER.test(header) && !onlyVariables(value)) return say.headerKey(header);
  }
  return checkedVariables(w, { name: entry.name, type: entry.type, url: entry.url, headers: entry.headers ?? {} });
}

export function keptThrough(before: McpServerEntry | undefined, entry: McpServerEntry): string[] {
  const kept = before?.secretHeaders ?? [];
  if (kept.length === 0 || !before?.url || !entry.url || before.type !== entry.type) return [];
  if (new URL(before.url).origin !== new URL(entry.url).origin) return [];
  const set = new Set(Object.keys(entry.headers ?? {}).map((name) => name.toLowerCase()));
  return kept.some((name) => set.has(name.toLowerCase())) ? [] : kept;
}

export function samePlace(before: McpServerEntry, entry: McpServerEntry): boolean {
  if (before.type !== entry.type) return false;
  if (entry.type === 'stdio') return before.command === entry.command;
  return !!before.url && !!entry.url && new URL(before.url).origin === new URL(entry.url).origin;
}

function checkedVariables(w: Words, entry: McpServerEntry): McpServerEntry | string {
  const written = keyWrittenOut(entry);
  if (written) return w.extensions.keyWritten(written);
  const refused = variablesOf(entry).filter((variable) => !passesToServer(variable));
  if (refused.length > 0) return w.extensions.ownVariables(refused);
  return entry;
}

export function variablesOf(entry: McpServerEntry): string[] {
  const names = new Set(entry.env ?? []);
  const texts = [entry.url ?? '', entry.command ?? '', ...(entry.args ?? []), ...Object.values(entry.headers ?? {})];
  for (const text of texts) for (const match of text.matchAll(VARIABLE)) if (match[1]) names.add(match[1]);
  return [...names];
}

// oxlint-disable-next-line jarvish/no-comments
/**
 * The variables kept in Jarvis that a server's url names. Claude Code fills a url only from its environment, where
 * these never are, so such a server is refused: a key goes in a header or an argument instead.
 */
export function keptInUrl(entry: McpServerEntry, kept: readonly { name: string }[]): string[] {
  const names = new Set(kept.map((variable) => variable.name));
  return [...(entry.url ?? '').matchAll(VARIABLE)].map((match) => match[1] ?? '').filter((name) => names.has(name));
}

export function missingVariables(
  entry: McpServerEntry,
  kept: readonly { name: string }[],
  inEnvironment: (name: string) => boolean,
  keychain = true,
): string[] {
  if (!keychain) return [];
  const names = new Set(kept.map((variable) => variable.name));
  const inUrl = new Set([...(entry.url ?? '').matchAll(VARIABLE)].map((match) => match[1] ?? ''));
  return variablesOf(entry).filter(
    (name) => !names.has(name) && !inUrl.has(name) && !inEnvironment(name) && VARIABLE_NAME.safeParse(name).success,
  );
}

// oxlint-disable-next-line jarvish/no-comments
/**
 * Whether a server would both keep header values from before variables and name a variable kept in Jarvis. Claude Code
 * takes one headersHelper a server, so one of the two would be lost: such a change waits until the old values have
 * moved into variables, which the wrapper does when it starts.
 */
export function oldAndKept(entry: McpServerEntry, kept: readonly { name: string }[]): boolean {
  if (!entry.secretHeaders?.length) return false;
  const names = new Set(kept.map((variable) => variable.name));
  return variablesOf(entry).some((name) => names.has(name));
}

export function serverDetail(entry: McpServerEntry, w: Words): string {
  const lines =
    entry.type === 'stdio'
      ? [`${entry.name} (stdio): ${[entry.command, ...(entry.args ?? [])].join(' ')}`]
      : [`${entry.name} (${entry.type}): ${entry.url}`];
  const headers = Object.keys(entry.headers ?? {});
  if (headers.length > 0) lines.push(w.extensions.headers(headers));
  if (entry.secretHeaders?.length) lines.push(w.extensions.secretHeaders(entry.secretHeaders));
  const variables = variablesOf(entry);
  if (variables.length > 0) lines.push(w.extensions.variables(variables));
  if (entry.allowed && entry.allowed.length > 0) lines.push(w.extensions.allowed(allowedText(entry.allowed, w)));
  return lines.join('\n');
}

function sameServer(a: McpServerEntry, b: McpServerEntry): boolean {
  const { allowed: _a, signedInAt: _signedA, ...restA } = a;
  const { allowed: _b, signedInAt: _signedB, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}

export function skillFile(skill: Skill): string {
  return `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body.trim()}\n`;
}

const OWNED = '.jarvis';

export function syncSkills(folder: string, skills: readonly Skill[]): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const kept = new Set(skills.map((skill) => skill.name));
  for (const entry of readdirSync(folder)) {
    const dir = join(folder, entry);
    if (!kept.has(entry) && existsSync(join(dir, OWNED)) && statSync(dir).isDirectory()) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  for (const skill of skills) {
    const dir = join(folder, skill.name);
    if (existsSync(dir) && !existsSync(join(dir, OWNED))) continue;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, OWNED), '', { mode: 0o600 });
    writeFileSync(join(dir, 'SKILL.md'), skillFile(skill), { mode: 0o600 });
  }
}

export function ownersSkill(folder: string, name: string): boolean {
  const dir = join(folder, name);
  return existsSync(dir) && !existsSync(join(dir, OWNED));
}

export function fingerprint(extensions: Extensions): string {
  return JSON.stringify(extensions);
}

const APPLIED = 'It takes effect from the next message (Jarvis restarts, and the conversation carries on).';

export type Change = { ok: true; message: string } | { ok: false; message: string };

const done = (message: string): Change => ({ ok: true, message });
const refused = (message: string): Change => ({ ok: false, message });

export function saveMcpServer(store: ExtensionsStore, entry: McpServerEntry, w: Words): Change {
  const say = w.extensions;
  const now = store.extensions().mcpServers;
  if (!now.some((server) => server.name === entry.name) && now.length >= MAX_SERVERS) {
    return refused(say.serversMax(MAX_SERVERS));
  }
  store.setMcpServer(entry);
  return done(say.applied(say.serverSaved(entry.name)));
}

export function removeMcpServer(store: ExtensionsStore, name: string, w: Words): Change {
  const say = w.extensions;
  return store.removeMcpServer(name) ? done(say.applied(say.serverRemoved(name))) : refused(say.noServer(name));
}

export function allowTool(store: ExtensionsStore, name: string, tool: string, w: Words, seen?: McpServerEntry): Change {
  const say = w.extensions;
  const now = store.extensions().mcpServers.find((server) => server.name === name);
  if (seen && (!now || !sameServer(now, seen))) return refused(say.serverChanged(name));
  if (!now) return refused(say.noServer(name));
  const what = tool === ALL_TOOLS ? say.allTools : say.tool(tool);
  if (runsWithoutAsking(now, tool)) return done(say.alreadyAllowed(name, what));
  const allowed = tool === ALL_TOOLS ? [ALL_TOOLS] : [...new Set([...(now.allowed ?? []), tool])];
  if (allowed.length > MAX_ALLOWED) return refused(say.allowedMax(MAX_ALLOWED));
  store.setMcpServer({ ...now, allowed });
  return done(say.allowedNow(name, what));
}

export function askAgain(store: ExtensionsStore, name: string, w: Words, tool?: string): Change {
  const say = w.extensions;
  const entry = store.extensions().mcpServers.find((server) => server.name === name);
  if (!entry) return refused(say.noServer(name));
  const allowed = entry.allowed ?? [];
  const kept = tool === undefined ? [] : allowed.filter((allowedTool) => allowedTool !== tool);
  if (kept.length === allowed.length) {
    return done(
      tool === undefined || !allowed.includes(ALL_TOOLS)
        ? say.alreadyAsks(name, tool === undefined ? say.tools : say.tool(tool))
        : say.allToolsSet(name, ALL_TOOLS),
    );
  }
  const { allowed: _dropped, ...rest } = entry;
  store.setMcpServer(kept.length > 0 ? { ...rest, allowed: kept } : rest);
  return done(say.asksNow(name, tool === undefined ? say.allTools : say.tool(tool)));
}

export function checkPlugin(input: unknown, w: Words): string | { path: string } {
  const parsed = pluginInput.safeParse(input);
  if (!parsed.success) return w.extensions.pluginPath;
  const { path } = parsed.data;
  if (!existsSync(join(path, '.claude-plugin', 'plugin.json'))) return w.extensions.noPluginThere(path);
  return { path };
}

export function savePlugin(store: ExtensionsStore, path: string, w: Words): Change {
  const say = w.extensions;
  const now = store.extensions().plugins;
  if (now.includes(path)) return done(say.pluginAlready(path));
  if (now.length >= MAX_PLUGINS) return refused(say.pluginsMax(MAX_PLUGINS));
  store.addPlugin(path);
  return done(say.applied(say.pluginAdded(path)));
}

export function removePlugin(store: ExtensionsStore, path: string, w: Words): Change {
  const say = w.extensions;
  return store.removePlugin(path) ? done(say.applied(say.pluginRemoved(path))) : refused(say.pluginNotAdded(path));
}

export function replacePlugin(store: ExtensionsStore, from: string, to: string, w: Words): Change {
  const say = w.extensions;
  const now = store.extensions().plugins;
  if (!now.includes(from)) return refused(say.pluginNotAdded(from));
  if (from === to) return done(say.pluginAlready(to));
  if (now.includes(to)) return refused(say.pluginAlready(to));
  store.removePlugin(from);
  store.addPlugin(to);
  return done(say.applied(say.pluginChanged(from, to)));
}

export function checkSkill(input: unknown, w: Words): Skill | string {
  const parsed = skillInput.safeParse(input);
  return parsed.success ? parsed.data : w.extensions.badSkill(MAX_SKILL_BODY);
}

export function saveSkill(
  store: ExtensionsStore,
  skill: Skill,
  w: Words,
  how: 'add' | 'change',
  skillsFolder?: string,
): Change {
  const say = w.extensions;
  const now = store.extensions().skills;
  const known = now.some((entry) => entry.name === skill.name);
  if (how === 'change' && !known) return refused(say.noSkill(skill.name));
  if (how === 'add') {
    if (known) return refused(say.skillExists(skill.name));
    if (skillsFolder && ownersSkill(skillsFolder, skill.name)) return refused(say.skillExists(skill.name));
    if (now.length >= MAX_SKILLS) return refused(say.skillsMax(MAX_SKILLS));
  }
  store.setSkill(skill);
  return done(say.applied(how === 'add' ? say.skillAdded(skill.name) : say.skillSaved(skill.name)));
}

export function removeSkill(store: ExtensionsStore, name: string, w: Words): Change {
  const say = w.extensions;
  return store.removeSkill(name) ? done(say.applied(say.skillRemoved(name))) : refused(say.noSkill(name));
}

export const SERVER_NAME = serverName;
export const SKILL_NAME = skillName;
export const TOOL_NAME = toolName;

export interface ExtensionToolsDeps {
  store: ExtensionsStore;
  action(request: ActionRequest): Promise<string | null>;
  actionForm?(
    request: ActionRequest,
    after?: AfterForm,
  ): Promise<{ choice: string | null; values: FormValues; standing?: true }>;
  variables?: VariableSecrets;
  inEnvironment?(name: string): boolean;
  words(): Words;
  skillsFolder?: string;
  secrets?: McpSecrets;
  pluginServers?: PluginServerRoutes;
  oauth: McpOAuth;
  conversationId?: string;
}

export function carrySignIn(before: McpServerEntry | undefined, entry: McpServerEntry): McpServerEntry {
  return before?.signedInAt && keepsSignIn(before, entry) ? { ...entry, signedInAt: before.signedInAt } : entry;
}

export function keepsSignIn(before: McpServerEntry, entry: McpServerEntry): boolean {
  return samePlace(before, entry) && !ownAuthorization(entry);
}

function signInText(state: 'needed' | 'signed-in' | null): string {
  return state === 'signed-in' ? ' / signed in' : state === 'needed' ? ' / sign-in needed (mcp_server_sign_in)' : '';
}

export function registerExtensionTools(
  server: McpServer,
  {
    store,
    action,
    actionForm = async (request) => ({ choice: await action(request), values: {} }),
    words,
    skillsFolder,
    secrets = mcpSecrets,
    variables: keychain = variableSecrets,
    inEnvironment = (name) => process.env[name] !== undefined,
    pluginServers,
    oauth,
    conversationId,
  }: ExtensionToolsDeps,
): void {
  const w = words();
  const confirm = async (step: string, detail: string) =>
    (await action({ kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail })) === ALLOW;
  const confirmWith = async (
    step: string,
    detail: string | undefined,
    fields: ActionField[],
    after: AfterForm,
  ): Promise<FormValues | null | typeof STANDING> => {
    const request: ActionRequest = {
      kind: 'permission',
      question: w.ask(step),
      options: permissionOptions(w),
      ...(detail ? { detail } : {}),
    };
    if (fields.length === 0) return (await action(request)) === ALLOW ? {} : null;
    const { choice, values, standing } = await actionForm({ ...request, fields }, after);
    if (standing) return STANDING;
    return choice === ALLOW ? values : null;
  };
  const keepTyped = (typed: FormValues) => keepAll({ store, variables: keychain }, typed, en);
  const signInOnCard = async (
    entry: McpServerEntry,
  ): Promise<{ opened: string } | { refused: Refusal } | { declined: true }> => {
    const found = await oauth.discover(entry);
    if ('refused' in found) return found;
    const detail = `${entry.name}: ${entry.url}\n${found.authorizationHost}`;
    if (!(await confirm(w.step.signInServer(entry.name, found.authorizationHost), detail))) return { declined: true };
    const live = store.extensions().mcpServers.find((each) => each.name === entry.name);
    if (live?.type !== entry.type || live.url !== entry.url || ownAuthorization(live)) return { refused: 'changed' };
    const signing = await oauth.signIn(live, {
      host: found.authorizationHost,
      ...(conversationId ? { conversationId } : {}),
    });
    return 'refused' in signing ? signing : { opened: signing.authorizationHost };
  };

  server.registerTool(
    'extensions_list',
    {
      title: 'List the added MCP servers, plugins and skills',
      description: 'Lists the MCP servers, plugins, skills and variables the user added to Jarvis.',
      inputSchema: {},
    },
    async () => {
      const { mcpServers, plugins, skills, variables = [] } = store.extensions();
      const states = await Promise.all(mcpServers.map((entry) => oauth.stateOrProbe(entry)));
      const lines = [
        'MCP servers:',
        ...(mcpServers.length > 0
          ? mcpServers.map(
              (entry, index) =>
                `- ${serverDetail(entry, en).replace(/\n/g, ' / ')}${entry.allowed?.length ? '' : ' / every tool asks each time'}${signInText(states[index] ?? null)}`,
            )
          : ['- none']),
        'Plugins:',
        ...(plugins.length > 0 ? plugins.map((path) => `- ${path}`) : ['- none']),
        'Skills:',
        ...(skills.length > 0 ? skills.map((skill) => `- ${skill.name}: ${skill.description}`) : ['- none']),
        'Variables kept in Jarvis (values in the Keychain, never shown):',
        ...(variables.length > 0 ? variables.map((variable) => `- \${${variable.name}}`) : ['- none']),
      ];
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'mcp_server_set',
    {
      title: 'Add or change an MCP server',
      description: 'Adds an MCP server, or replaces the one with the same name.',
      inputSchema: {
        name: z.string(),
        type: z.enum(['http', 'sse', 'stdio']),
        url: z.string().optional(),
        headers: z.record(z.string(), z.string()).optional().describe('Keys as ${VARIABLE_NAME}'),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.array(z.string()).optional().describe('Names of environment variables to pass'),
      },
    },
    async (input) => {
      const checked = checkMcpServer(input, en);
      if (typeof checked === 'string') return failed(checked);
      const inUrl = keptInUrl(checked, store.extensions().variables ?? []);
      if (inUrl.length > 0) return failed(en.extensions.keptInUrl(inUrl));
      const before = store.extensions().mcpServers.find((server) => server.name === checked.name);
      const known = before !== undefined;
      const kept = keptThrough(before, checked);
      const entry: McpServerEntry =
        kept.length > 0 ? { ...checked, secretHeaders: kept, secretsAt: before?.secretsAt ?? 0 } : checked;
      const keptVariables = store.extensions().variables ?? [];
      const missing = missingVariables(entry, keptVariables, inEnvironment, keychain.available);
      if (oldAndKept(entry, [...keptVariables, ...missing.map((name) => ({ name }))])) {
        return failed(en.extensions.oldHeaders(entry.name));
      }
      if (keptVariables.length + missing.length > MAX_VARIABLES) {
        return failed(en.extensions.variablesMax(MAX_VARIABLES));
      }
      const letGo = kept.length === 0 && (before?.secretHeaders?.length ?? 0) > 0;
      if (!known && store.extensions().mcpServers.length >= MAX_SERVERS) {
        return failed(`Up to ${MAX_SERVERS} MCP servers can be added.`);
      }
      const step = known ? w.step.changeServer(entry.name) : w.step.connectServer(entry.name);
      const dropped =
        (before?.allowed?.length ? w.extensions.asksAgain(allowedText(before.allowed, w)) : '') +
        (letGo && before?.secretHeaders ? w.extensions.secretsLetGo(before.secretHeaders) : '');
      const fields: ActionField[] = missing.map((name) => ({ id: name, label: name, type: 'secret', required: true }));
      const typed = await confirmWith(step, serverDetail(entry, w) + dropped, fields, {
        kind: 'server',
        entry,
        letGo,
      });
      if (typed === STANDING) return text(STANDING);
      if (typed === null) return failed('The user did not allow it, so nothing was saved.');
      const notKept = await keepTyped(typed);
      if (notKept) return failed(`${notKept} The server was not saved.`);
      const { change, saved: committed } = await commitMcpServer({ store, secrets, oauth }, entry, letGo, en);
      const names = Object.keys(typed);
      const typedLine =
        names.length > 0
          ? ` The user typed the values of ${names.join(', ')} on the card; they are kept in the Keychain.`
          : '';
      if (!change.ok) return answered(change);
      const saved = `${change.message}${typedLine}`;
      if (committed.signedInAt) return text(saved);
      const signing = await signInOnCard(committed);
      if ('opened' in signing) return text(`${saved} ${signedInOpened(signing.opened)}`);
      if ('declined' in signing) {
        return text(`${saved} The server asks for a sign-in; the user did not allow it yet (mcp_server_sign_in).`);
      }
      if (!oauth.needsSignIn(committed)) return text(saved);
      return text(`${saved} The server asks for a sign-in, which cannot start: ${refusedText(signing.refused)}`);
    },
  );

  server.registerTool(
    'mcp_server_remove',
    {
      title: 'Remove an MCP server',
      description: 'Removes an added MCP server.',
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: serverName }).safeParse(input);
      if (!parsed.success) return failed('Pass the name of the server to remove.');
      const name = parsed.data.name;
      if (!store.extensions().mcpServers.some((each) => each.name === name))
        return failed(en.extensions.noServer(name));
      if (!(await oauth.forget(name))) return failed(`${en.oauth.notSignedOut} The server was not removed.`);
      const change = removeMcpServer(store, name, en);
      if (change.ok) await secrets.remove(name);
      return answered(change);
    },
  );

  server.registerTool(
    'mcp_server_sign_in',
    {
      title: 'Sign in to an MCP server',
      description: 'Signs in to an added MCP server that asks for a sign-in, in the browser.',
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: serverName }).safeParse(input);
      if (!parsed.success) return failed('Pass the name of the server to sign in to.');
      const entry = store.extensions().mcpServers.find((each) => each.name === parsed.data.name);
      if (!entry) return failed(en.extensions.noServer(parsed.data.name));
      const signing = await signInOnCard(entry);
      if ('refused' in signing) return failed(refusedText(signing.refused));
      if ('declined' in signing) return failed('The user did not allow it, so nothing was opened.');
      return text(signedInOpened(signing.opened));
    },
  );

  server.registerTool(
    'mcp_server_sign_out',
    {
      title: 'Sign out of an MCP server',
      description: 'Signs out of an added MCP server and lets its sign-in go from the Keychain.',
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: serverName }).safeParse(input);
      if (!parsed.success) return failed('Pass the name of the server to sign out of.');
      const entry = store.extensions().mcpServers.find((each) => each.name === parsed.data.name);
      if (!entry) return failed(en.extensions.noServer(parsed.data.name));
      if (!(await oauth.signOut(entry.name))) return failed(en.oauth.notSignedOut);
      return text(`${en.oauth.signedOut(entry.name)} ${APPLIED}`);
    },
  );

  server.registerTool(
    'variable_set',
    {
      title: 'Ask the user for a variable for the MCP servers',
      description: "Asks the user to type a variable's value on the card, hidden, and keeps it in the Keychain.",
      inputSchema: { name: z.string().describe('e.g. NOTION_TOKEN') },
    },
    async (input) => {
      const parsed = z.object({ name: VARIABLE_NAME }).safeParse(input);
      if (!parsed.success) return failed(en.extensions.badVariableName);
      const { name } = parsed.data;
      if (!keychain.available) return failed(en.extensions.noKeychain);
      const kept = store.extensions().variables ?? [];
      const known = kept.some((each) => each.name === name);
      if (!known && kept.length >= MAX_VARIABLES) return failed(en.extensions.variablesMax(MAX_VARIABLES));
      const step = known ? w.step.changeVariable(name) : w.step.keepVariable(name);
      const typed = await confirmWith(step, undefined, [{ id: name, label: name, type: 'secret', required: true }], {
        kind: 'variables',
      });
      if (typed === STANDING) return text(STANDING);
      if (typed === null) return failed('The user did not allow it, so nothing was kept.');
      if (typed[name] === undefined) return failed('Nothing was typed, so nothing was kept.');
      const notKept = await keepTyped(typed);
      if (notKept) return failed(notKept);
      return text(`Kept the variable ${name}; its value is in the Keychain. Write it as \${${name}}. ${APPLIED}`);
    },
  );

  server.registerTool(
    'variable_remove',
    {
      title: 'Remove a variable for the MCP servers',
      description: 'Removes a variable and lets its value go from the Keychain.',
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: VARIABLE_NAME }).safeParse(input);
      if (!parsed.success) return failed(en.extensions.badVariableName);
      return answered(await dropVariable(store, keychain, parsed.data.name, en));
    },
  );

  const pluginServer = (name: string) =>
    PLUGIN_SERVER_NAME.test(name)
      ? pluginServers?.permissions.servers().find((each) => each.source === 'plugin' && each.name === name)
      : undefined;

  server.registerTool(
    'mcp_tool_allow',
    {
      title: "Let a server's tools run without asking",
      description: "Lets an added or a plugin's MCP server's tool run without asking.",
      inputSchema: { server: z.string(), tool: z.string().describe(`${ALL_TOOLS} for every tool`) },
    },
    async (input) => {
      const bare = bareTool(input);
      const plugin = pluginServer(String((bare as { server?: unknown }).server ?? '').trim());
      if (plugin && pluginServers) {
        const tool = toolName.safeParse((bare as { tool?: unknown }).tool);
        if (!tool.success) return failed("Pass the tool's name as tool (* for every tool).");
        if (plugin.allowed.includes(ALL_TOOLS) || plugin.allowed.includes(tool.data)) {
          return text(`Tool "${tool.data}" of "${plugin.name}" already runs without asking.`);
        }
        const what = tool.data === ALL_TOOLS ? w.extensions.allTools : w.extensions.tool(tool.data);
        if (!(await confirm(w.step.allowTools(plugin.name, what), plugin.label))) {
          return failed('The user did not allow it, so it still asks every time.');
        }
        return pluginServers.permissions.allow(plugin.name, tool.data)
          ? text(en.extensions.allowedNow(plugin.name, toolWordsEn(tool.data)))
          : failed(`Up to ${MAX_ALLOWED} tools of one server can run without asking.`);
      }
      const parsed = toolInput.safeParse(bare);
      if (!parsed.success)
        return failed("Pass the server's name as server and the tool's name as tool (* for every tool).");
      const { server: name, tool } = parsed.data;
      const entry = store.extensions().mcpServers.find((server) => server.name === name);
      if (!entry) return failed(`There is no MCP server "${name}".`);
      if (runsWithoutAsking(entry, tool)) return text(`Tool "${tool}" of "${name}" already runs without asking.`);
      const allowed = tool === ALL_TOOLS ? [ALL_TOOLS] : [...(entry.allowed ?? []), tool];
      if (allowed.length > MAX_ALLOWED)
        return failed(`Up to ${MAX_ALLOWED} tools of one server can run without asking.`);
      const what = tool === ALL_TOOLS ? w.extensions.allTools : w.extensions.tool(tool);
      if (!(await confirm(w.step.allowTools(name, what), serverDetail({ ...entry, allowed }, w)))) {
        return failed('The user did not allow it, so it still asks every time.');
      }
      return answered(allowTool(store, name, tool, en, entry));
    },
  );

  server.registerTool(
    'mcp_tool_ask',
    {
      title: "Make a server's tools ask every time again",
      description: "Makes an added or a plugin's MCP server's tools ask every time again.",
      inputSchema: { server: z.string(), tool: z.string().optional().describe('All when left out') },
    },
    async (input) => {
      const bare = bareTool(input);
      const plugin = pluginServer(String((bare as { server?: unknown }).server ?? '').trim());
      if (plugin && pluginServers) {
        const tool = toolName.optional().safeParse((bare as { tool?: unknown }).tool);
        if (!tool.success) return failed("Pass the tool's name as tool, or leave it out for all.");
        if (tool.data !== undefined && tool.data !== ALL_TOOLS && plugin.allowed.includes(ALL_TOOLS)) {
          return failed(en.extensions.allToolsSet(plugin.name, ALL_TOOLS));
        }
        pluginServers.permissions.askAgain(plugin.name, tool.data);
        return text(en.extensions.asksNow(plugin.name, toolWordsEn(tool.data ?? ALL_TOOLS)));
      }
      const parsed = z.object({ server: serverName, tool: toolName.optional() }).safeParse(bare);
      if (!parsed.success) return failed("Pass the server's name as server.");
      return answered(askAgain(store, parsed.data.server, en, parsed.data.tool));
    },
  );

  server.registerTool(
    'plugin_add',
    {
      title: 'Add or move a Claude Code plugin',
      description: 'Adds a Claude Code plugin folder, or moves an added one to another folder.',
      inputSchema: {
        path: z.string(),
        from: z.string().optional().describe('The folder it was added from, to move it'),
      },
    },
    async ({ path: given, from }) => {
      const checked = checkPlugin({ path: given }, en);
      if (typeof checked === 'string') return failed(checked);
      const { path } = checked;
      const plugins = store.extensions().plugins;
      if (from !== undefined) {
        if (!plugins.includes(from)) return failed(en.extensions.pluginNotAdded(from));
        if (!(await confirm(w.step.addPlugin, `${from} → ${path}`))) {
          return failed('The user did not allow it, so nothing was saved.');
        }
        return answered(replacePlugin(store, from, path, en));
      }
      if (plugins.includes(path)) return text(`${path} is already added.`);
      if (plugins.length >= MAX_PLUGINS) return failed(`Up to ${MAX_PLUGINS} plugins can be added.`);
      if (!(await confirm(w.step.addPlugin, path))) {
        return failed('The user did not allow it, so nothing was saved.');
      }
      return answered(savePlugin(store, path, en));
    },
  );

  server.registerTool(
    'plugin_remove',
    {
      title: 'Remove a Claude Code plugin',
      description: 'Removes an added plugin.',
      inputSchema: { path: z.string() },
    },
    async (input) => {
      const parsed = pluginInput.safeParse(input);
      if (!parsed.success) return failed('Pass the folder of the plugin to remove as an absolute path.');
      return answered(removePlugin(store, parsed.data.path, en));
    },
  );

  server.registerTool(
    'skill_set',
    {
      title: 'Add or change a skill',
      description: 'Adds a skill, or replaces the one with the same name.',
      inputSchema: { name: z.string(), description: z.string(), body: z.string() },
    },
    async (input) => {
      const parsed = skillInput.safeParse(input);
      if (!parsed.success) {
        return failed(
          `Pass name as lowercase letters, digits and - (up to 64 characters), description as one line, and body up to ${MAX_SKILL_BODY} characters.`,
        );
      }
      const skill = parsed.data;
      if (skillsFolder && ownersSkill(skillsFolder, skill.name)) {
        return failed(
          `The user placed a skill named "${skill.name}" themselves, and it cannot be rewritten. Use another name.`,
        );
      }
      const known = store.extensions().skills.some((entry) => entry.name === skill.name);
      if (!known && store.extensions().skills.length >= MAX_SKILLS)
        return failed(`Up to ${MAX_SKILLS} skills can be added.`);
      const step = known ? w.step.rewriteSkill(skill.name) : w.step.addSkill(skill.name);
      const detail = `${skill.name}: ${skill.description}\n\n${skill.body}`;
      if (!(await confirm(step, detail))) {
        return failed('The user did not allow it, so nothing was saved.');
      }
      const now = store.extensions().skills;
      if (!now.some((entry) => entry.name === skill.name) && now.length >= MAX_SKILLS) {
        return failed(`Up to ${MAX_SKILLS} skills can be added.`);
      }
      store.setSkill(skill);
      return text(`Saved skill "${skill.name}". ${APPLIED}`);
    },
  );

  server.registerTool(
    'skill_remove',
    {
      title: 'Remove a skill',
      description: 'Removes an added skill.',
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: skillName }).safeParse(input);
      if (!parsed.success) return failed('Pass the name of the skill to remove.');
      return answered(removeSkill(store, parsed.data.name, en));
    },
  );
}

function refusedText(refusal: Refusal): string {
  return en.oauth.refused[refusal];
}

function signedInOpened(host: string): string {
  return `Opened the browser to sign in at ${host}. When the user finishes there, Jarvis tells them, and the server works from their next message.`;
}

function toolWordsEn(tool: string): string {
  return tool === ALL_TOOLS ? en.extensions.allTools : en.extensions.tool(tool);
}

function bareTool(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return input;
  const { server, tool } = input as { server?: unknown; tool?: unknown };
  if (typeof server !== 'string' || typeof tool !== 'string') return input;
  const prefix = `mcp__${server.trim()}__`;
  const trimmed = tool.trim();
  return trimmed.startsWith(prefix) && trimmed.length > prefix.length
    ? { ...input, tool: trimmed.slice(prefix.length) }
    : input;
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function answered(change: Change) {
  return change.ok ? text(change.message) : failed(change.message);
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

export interface FormFinishDeps {
  store: ExtensionsStore;
  variables: VariableSecrets;
  secrets: McpSecrets;
  oauth?: Pick<McpOAuth, 'forget' | 'probe'>;
}

export async function commitMcpServer(
  { store, secrets, oauth }: Pick<FormFinishDeps, 'store' | 'secrets' | 'oauth'>,
  asked: McpServerEntry,
  letGo: boolean,
  w: Words,
): Promise<{ change: Change; saved: McpServerEntry }> {
  const { signedInAt: _at, ...entry } = asked;
  const live = store.extensions().mcpServers.find((server) => server.name === entry.name);
  const saved = carrySignIn(live, entry);
  if (live && !keepsSignIn(live, saved) && oauth && !(await oauth.forget(saved.name))) {
    return { change: refused(w.oauth.notMoved), saved: live };
  }
  const change = saveMcpServer(store, saved, w);
  if (!change.ok) return { change, saved };
  if (letGo) await secrets.remove(saved.name);
  return { change, saved };
}

async function keepAll(
  { store, variables }: Pick<FormFinishDeps, 'store' | 'variables'>,
  typed: FormValues,
  w: Words,
): Promise<string | null> {
  for (const [name, value] of Object.entries(typed)) {
    const change = await keepVariable(store, variables, name, value, w);
    if (!change.ok) return change.message;
  }
  return null;
}

export async function finishExtensionForm(
  deps: FormFinishDeps,
  after: Exclude<AfterForm, { kind: 'api-key' }>,
  typed: FormValues,
  w: Words,
): Promise<string | null> {
  const notKept = await keepAll(deps, typed, w);
  if (notKept || after.kind === 'variables') return notKept;
  const { change, saved } = await commitMcpServer(deps, after.entry, after.letGo, w);
  if (!change.ok) return change.message;
  if (!saved.signedInAt) void deps.oauth?.probe(saved);
  return null;
}
