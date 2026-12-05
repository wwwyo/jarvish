// What the owner adds to Jarvis beyond its own tools: MCP servers, Claude Code plugins and skills. They are
// kept in the wrapper, apart from the owner's own Claude Code, and edited by asking Jarvis, through the tools
// here. Adding or changing one is asked of the owner on the card first, since a page or a mail Jarvis read could
// otherwise talk it into connecting something. The harness picks the change up when the next message starts,
// restarting Claude Code (or rebuilding Pi's agent) and resuming the talk. Keys are never kept here: a server
// names the variables that hold them, as ${NAME}, and only those variables reach it. The owner types a variable's
// value on the card that asks to add the server or the variable (a form card), or in the settings window; it goes to
// the macOS Keychain (variables.ts) and only its name is kept here. A name no such variable holds is read from the
// environment. Jarvis can neither see nor set such a value.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { HEADER_NAME, onlyVariables, VARIABLE } from '../src/header-value.ts';
import { ALLOW, type FormValues, permissionOptions } from './answers.ts';
import type { AskField, AskRequest } from './events.ts';
import { type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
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
  /** http / sse: where the server is. */
  url?: string;
  /** http / sse: request headers; a key is written as ${NAME}, never as its value. */
  headers?: Record<string, string>;
  /**
   * http / sse: the headers whose values the owner typed in the settings window before variables, by name. The values
   * are only in the macOS Keychain (mcp-secrets.ts), and move into variables when the wrapper starts (variables.ts).
   */
  secretHeaders?: string[];
  /** When those values were last kept, so a new value restarts the connection. */
  secretsAt?: number;
  /** stdio: the command that starts the server, and its arguments. */
  command?: string;
  args?: string[];
  /** stdio: the environment variables handed to the server, by name. */
  env?: string[];
  /**
   * The server's tools the owner lets run without a question each time; `*` is every tool. Only set through
   * `mcp_tool_allow`, on the owner's yes, and dropped when the server itself is changed.
   */
  allowed?: string[];
}

export interface Skill {
  name: string;
  /** When to use it: the line Claude reads before it opens the skill. */
  description: string;
  /** The skill's instructions (SKILL.md below its header). */
  body: string;
}

export interface Extensions {
  mcpServers: McpServerEntry[];
  /** Folders of Claude Code plugins. */
  plugins: string[];
  skills: Skill[];
  /** The variables the owner keeps for the servers, by name (variables.ts); left out when there are none. */
  variables?: KeptVariable[];
}

/** Where they are kept (the wrapper's Store). */
export interface ExtensionsStore {
  extensions(): Extensions;
  setMcpServer(entry: McpServerEntry): void;
  removeMcpServer(name: string): boolean;
  addPlugin(path: string): void;
  removePlugin(path: string): boolean;
  setSkill(skill: Skill): void;
  removeSkill(name: string): boolean;
  /** The variables the owner keeps for the servers (variables.ts): names here, values in the Keychain. */
  setVariable(variable: KeptVariable): void;
  removeVariable(name: string): boolean;
}

/** The wrapper's own server takes this name; nothing the owner adds may take it. */
export const RESERVED_SERVER = 'jarvis';
export const MAX_SERVERS = 30;
export const MAX_PLUGINS = 30;
export const MAX_SKILLS = 100;
/** Every tool of a server, in `allowed`. */
export const ALL_TOOLS = '*';
const MAX_ALLOWED = 100;

/** True when the owner lets this tool of the server run without asking. */
export function runsWithoutAsking(entry: McpServerEntry, tool: string): boolean {
  return (entry.allowed ?? []).some((allowed) => allowed === ALL_TOOLS || allowed === tool);
}

/** The allowed tools in words, for the card and the list. */
function allowedText(allowed: readonly string[], w: Words): string {
  return allowed.includes(ALL_TOOLS) ? w.extensions.allTools : allowed.join(', ');
}
const MAX_SKILL_BODY = 20_000;
/** A header with one of these names carries a key, so its value must name a variable instead. */
const SECRET_HEADER = /auth|token|key|secret|cookie|session|password/i;
/** An argument or query parameter whose name says it carries a key, like --api-key=… or ?token=…. */
const SECRET_NAME = /auth|token|key|secret|password/i;
const SECRET_FLAG = /^--?([A-Za-z0-9_-]+)(?:=(.*))?$/s;

/**
 * Variables never handed to a server the owner adds: those that would sign anything in as Claude, and the
 * wrapper's own (JARVIS_*). The same for Claude Code and for Pi.
 */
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

/**
 * A query name with each %XX in the ASCII range decoded and a broken escape kept, so a name like
 * `api_%6B%65%79%ZZ` (which decodeURIComponent refuses) is still read as `api_key%ZZ`, as URLSearchParams reads it.
 */
function asciiEscapes(name: string): string {
  return name.replace(/%([0-7][0-9A-Fa-f])/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/** The first key written as it is in a url's query or in a command's arguments, by its name. */
function keyWrittenOut(entry: { url?: string; args?: string[] }): string | null {
  for (const [, key, value] of (entry.url ?? '').matchAll(/[?&]([^=&#]+)=([^&#]*)/g)) {
    if (key && SECRET_NAME.test(asciiEscapes(key)) && !onlyVariables(decoded(value ?? ''))) return asciiEscapes(key);
  }
  const args = entry.args ?? [];
  for (const [index, arg] of args.entries()) {
    const flag = SECRET_FLAG.exec(arg);
    if (!flag?.[1] || !SECRET_NAME.test(flag[1])) continue;
    // A flag on its own (--no-auth) is followed by another flag, not by its value.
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

/** Checks an MCP server the owner asked for; the reason in plain words when it cannot be kept. */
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

/**
 * What a change Jarvis makes keeps of the values the owner typed for the server: all of them when it is still the
 * same kind of server at the same origin and sets none of those headers itself, so a key never follows the server
 * somewhere else; otherwise none.
 */
export function keptThrough(before: McpServerEntry | undefined, entry: McpServerEntry): string[] {
  const kept = before?.secretHeaders ?? [];
  if (kept.length === 0 || !before?.url || !entry.url || before.type !== entry.type) return [];
  if (new URL(before.url).origin !== new URL(entry.url).origin) return [];
  const set = new Set(Object.keys(entry.headers ?? {}).map((name) => name.toLowerCase()));
  return kept.some((name) => set.has(name.toLowerCase())) ? [] : kept;
}

/**
 * Whether the server, changed in the settings window, still points where it did: the same kind of server at the same
 * origin, or the same command. Only then do the tools the owner let run without asking keep running so.
 */
export function samePlace(before: McpServerEntry, entry: McpServerEntry): boolean {
  if (before.type !== entry.type) return false;
  if (entry.type === 'stdio') return before.command === entry.command;
  return !!before.url && !!entry.url && new URL(before.url).origin === new URL(entry.url).origin;
}

/** The last checks, for every type: no key written as it is, and no variable that is never passed on. */
function checkedVariables(w: Words, entry: McpServerEntry): McpServerEntry | string {
  const written = keyWrittenOut(entry);
  if (written) return w.extensions.keyWritten(written);
  const refused = variablesOf(entry).filter((variable) => !passesToServer(variable));
  if (refused.length > 0) return w.extensions.ownVariables(refused);
  return entry;
}

/** The environment variables a server reads: those its url, headers and arguments name, and its env. */
export function variablesOf(entry: McpServerEntry): string[] {
  const names = new Set(entry.env ?? []);
  const texts = [entry.url ?? '', entry.command ?? '', ...(entry.args ?? []), ...Object.values(entry.headers ?? {})];
  for (const text of texts) for (const match of text.matchAll(VARIABLE)) if (match[1]) names.add(match[1]);
  return [...names];
}

/**
 * The variables kept in Jarvis that a server's url names. Claude Code fills a url only from its environment, where
 * these never are, so such a server is refused: a key goes in a header or an argument instead.
 */
export function keptInUrl(entry: McpServerEntry, kept: readonly { name: string }[]): string[] {
  const names = new Set(kept.map((variable) => variable.name));
  return [...(entry.url ?? '').matchAll(VARIABLE)].map((match) => match[1] ?? '').filter((name) => names.has(name));
}

/**
 * The variables a server names that hold no value yet: not kept in Jarvis, not in the wrapper's environment, and not
 * in its url (filled only from the environment). The card asks for these, which needs the Keychain.
 */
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

/** What the card shows of a server: what will really be reached or run. Never spoken. */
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

/** The same server, apart from which of its tools run without asking. */
function sameServer(a: McpServerEntry, b: McpServerEntry): boolean {
  const { allowed: _a, ...restA } = a;
  const { allowed: _b, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}

/** SKILL.md as Claude Code reads it. */
export function skillFile(skill: Skill): string {
  return `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body.trim()}\n`;
}

/** Marks a skill folder as the wrapper's, so only those are ever removed. */
const OWNED = '.jarvis';

/**
 * Writes the skills into Claude Code's skills folder and removes the ones the wrapper wrote that are no longer
 * kept. Folders the wrapper did not write are left alone.
 */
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
    if (existsSync(dir) && !existsSync(join(dir, OWNED))) continue; // the owner's own folder of that name
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, OWNED), '', { mode: 0o600 });
    writeFileSync(join(dir, 'SKILL.md'), skillFile(skill), { mode: 0o600 });
  }
}

/** True when the skills folder holds the owner's own skill of that name, which the wrapper never overwrites. */
export function ownersSkill(folder: string, name: string): boolean {
  const dir = join(folder, name);
  return existsSync(dir) && !existsSync(join(dir, OWNED));
}

/** Changes whenever what is kept changes, so a harness knows to start again. */
export function fingerprint(extensions: Extensions): string {
  return JSON.stringify(extensions);
}

/** Said in Jarvis's tool descriptions, which the model reads in English. */
const APPLIED = 'It takes effect from the next message (Jarvis restarts, and the conversation carries on).';

/** What a change came to, in words for the owner. */
export type Change = { ok: true; message: string } | { ok: false; message: string };

const done = (message: string): Change => ({ ok: true, message });
const refused = (message: string): Change => ({ ok: false, message });

/**
 * Keeps a checked server, or the same name changed (which drops the tools that ran without asking). Called once
 * the owner has said yes: on the card for Jarvis's tool, by their own click in the settings window. The words are
 * the owner's, in the language they picked.
 */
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

/**
 * Lets a tool of the server (or `*`, all of them) run without asking. `seen` is the server as the owner saw it
 * when they said yes; if it changed or went since, nothing is kept.
 */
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
  // Read at each tool call (tool-permissions.ts): it holds from the next call on, with no restart.
  return done(say.allowedNow(name, what));
}

/** Has a tool that ran without asking ask again; with no tool, every tool of the server. */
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

/** The plugin folder from what was asked, or why it cannot be added. */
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

/**
 * Puts the plugin at another folder in place of the one added before, on the owner's click in the settings window.
 * The new folder is checked as one being added.
 */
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

/** Checks a skill the owner wrote; the reason in plain words when it cannot be kept. */
export function checkSkill(input: unknown, w: Words): Skill | string {
  const parsed = skillInput.safeParse(input);
  return parsed.success ? parsed.data : w.extensions.badSkill(MAX_SKILL_BODY);
}

/**
 * Adds a skill the owner wrote in the settings window, or rewrites one of theirs. A new one never takes the name of a
 * skill already kept, or of one the owner placed in the skills folder themselves (`skillsFolder`), which the wrapper
 * never overwrites.
 */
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
  /** Asks the owner on the card; the option id they picked, or null. */
  ask(request: AskRequest): Promise<string | null>;
  /** Asks on a form card: the option id they picked, or null, and what they filled in (never handed to the model). */
  askForm?(request: AskRequest): Promise<{ choice: string | null; values: FormValues }>;
  /** Where the variables' values go (variables.ts). */
  variables?: VariableSecrets;
  /** Whether the wrapper's environment holds a variable, so a server's ${NAME} is filled without one kept here. */
  inEnvironment?(name: string): boolean;
  /** The owner's words for the card, in the language they picked. */
  words(): Words;
  /** Jarvis's Claude Code skills folder, to refuse a name the owner's own skill already uses. */
  skillsFolder?: string;
  /** Where the header values the owner typed in the settings window are kept, to let them go with the server. */
  secrets?: McpSecrets;
}

export function registerExtensionTools(
  server: McpServer,
  {
    store,
    ask,
    askForm = async (request) => ({ choice: await ask(request), values: {} }),
    words,
    skillsFolder,
    secrets = mcpSecrets,
    variables: keychain = variableSecrets,
    inEnvironment = (name) => process.env[name] !== undefined,
  }: ExtensionToolsDeps,
): void {
  // The card is in the owner's language; what the tools answer is for the model, which reads English.
  const w = words();
  const confirm = async (step: string, detail: string) =>
    (await ask({ kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail })) === ALLOW;
  // A permission with fields to fill in; what was typed comes back only when they allowed it.
  const confirmWith = async (step: string, detail: string, fields: AskField[]): Promise<FormValues | null> => {
    const request: AskRequest = { kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail };
    if (fields.length === 0) return (await ask(request)) === ALLOW ? {} : null;
    const { choice, values } = await askForm({ ...request, fields });
    return choice === ALLOW ? values : null;
  };
  /** Keeps what was typed for each variable; the first refusal in words for the model, or null when all were kept. */
  const keepTyped = async (typed: FormValues): Promise<string | null> => {
    for (const [name, value] of Object.entries(typed)) {
      const change = await keepVariable(store, keychain, name, value, en);
      if (!change.ok) return change.message;
    }
    return null;
  };

  server.registerTool(
    'extensions_list',
    {
      title: 'List the added MCP servers, plugins and skills',
      description:
        "Lists the MCP servers (and which of their tools run without asking), Claude Code plugins, skills and the variables for the servers the user added to Jarvis. When the user asks to see their MCP, they mean these, not Claude Code's /mcp or claude.ai's connectors. To show them on screen, open the settings window with settings_open.",
      inputSchema: {},
    },
    async () => {
      const { mcpServers, plugins, skills, variables = [] } = store.extensions();
      const lines = [
        'MCP servers:',
        ...(mcpServers.length > 0
          ? mcpServers.map(
              (entry) =>
                `- ${serverDetail(entry, en).replace(/\n/g, ' / ')}${entry.allowed?.length ? '' : ' / every tool asks each time'}`,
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
      description: `Only when the user asks, adds an MCP server for Jarvis to use, or changes the one with the same name (fields not passed are dropped). Confirms with the user on screen before saving. http and sse take url (and headers); stdio takes command, args and env. A header's value that is not secret (a team id, a version) is written as it is. Never write a key or token value in headers, the url or args; write \${VARIABLE_NAME} instead (e.g. headers {"Authorization": "Bearer \${NOTION_TOKEN}"}, args ["--api-key", "\${SERVICE_API_KEY}"]). A \${NAME} is filled from the variables the user keeps in Jarvis (extensions_list names them; their values are in the macOS Keychain and you never see them), or else from the environment. When a \${NAME} has no value yet (no variable kept in Jarvis and none in the environment), the confirmation card asks the user to type it there, hidden, and keeps it in the Keychain: never ask for a key's value in the conversation, by text or by voice, and never send the user to the settings window for it. A variable kept in Jarvis can be named in headers, args and env, not in the url. Variables starting with JARVIS_ and Claude's sign-in variables cannot be passed. For stdio, env is the list of the names of variables to pass. The name "${RESERVED_SERVER}" cannot be used. Up to ${MAX_SERVERS} servers. ${APPLIED}`,
      inputSchema: {
        name: z.string().describe("The server's name (letters, digits, - and _)"),
        type: z.enum(['http', 'sse', 'stdio']),
        url: z.string().optional(),
        // The ${NAME} form is meant literally.
        headers: z.record(z.string(), z.string()).optional().describe('Write keys as ${VARIABLE_NAME}'),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.array(z.string()).optional().describe('The names of environment variables to pass to the server'),
      },
    },
    async (input) => {
      const checked = checkMcpServer(input, en);
      if (typeof checked === 'string') return failed(checked);
      const inUrl = keptInUrl(checked, store.extensions().variables ?? []);
      if (inUrl.length > 0) return failed(en.extensions.keptInUrl(inUrl));
      const before = store.extensions().mcpServers.find((server) => server.name === checked.name);
      const known = before !== undefined;
      // The values the owner typed stay only while the key cannot follow the server somewhere else.
      const kept = keptThrough(before, checked);
      const entry: McpServerEntry =
        kept.length > 0 ? { ...checked, secretHeaders: kept, secretsAt: before?.secretsAt ?? 0 } : checked;
      const keptVariables = store.extensions().variables ?? [];
      // The variables it names that hold no value yet are typed on the card, hidden, as it is allowed.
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
      // A changed server is a new thing to trust, so the tools that ran without a question ask again.
      const dropped =
        (before?.allowed?.length ? w.extensions.asksAgain(allowedText(before.allowed, w)) : '') +
        (letGo && before?.secretHeaders ? w.extensions.secretsLetGo(before.secretHeaders) : '');
      const fields: AskField[] = missing.map((name) => ({ id: name, label: name, type: 'secret', required: true }));
      const typed = await confirmWith(step, serverDetail(entry, w) + dropped, fields);
      if (typed === null) return failed('The user did not allow it, so nothing was saved.');
      const notKept = await keepTyped(typed);
      if (notKept) return failed(`${notKept} The server was not saved.`);
      // Another server may have been added while the card waited.
      const change = saveMcpServer(store, entry, en);
      if (change.ok && letGo) await secrets.remove(entry.name);
      const names = Object.keys(typed);
      if (change.ok && names.length > 0) {
        return text(
          `${change.message} The user typed the values of ${names.join(', ')} on the card; they are kept in the Keychain.`,
        );
      }
      return answered(change);
    },
  );

  server.registerTool(
    'mcp_server_remove',
    {
      title: 'Remove an MCP server',
      description: `When the user asks, removes an added MCP server. ${APPLIED}`,
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: serverName }).safeParse(input);
      if (!parsed.success) return failed('Pass the name of the server to remove.');
      const change = removeMcpServer(store, parsed.data.name, en);
      if (change.ok) await secrets.remove(parsed.data.name);
      return answered(change);
    },
  );

  server.registerTool(
    'variable_set',
    {
      title: 'Ask the user for a variable for the MCP servers',
      description: `When the user wants to keep a key or token for an MCP server, or change one they keep, asks them to type its value on the card, hidden. The value goes to the macOS Keychain and you never see it; write it into a server as \${NAME}. Never ask for the value in the conversation. A server's missing variables are already asked for by mcp_server_set, so this is for a variable on its own. name is letters, digits and _ (not starting with a digit or JARVIS_). Up to ${MAX_VARIABLES} variables. ${APPLIED}`,
      inputSchema: { name: z.string().describe("The variable's name (e.g. NOTION_TOKEN)") },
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
      const typed = await confirmWith(step, `\${${name}}`, [{ id: name, label: name, type: 'secret', required: true }]);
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
      description: `When the user asks, removes a variable kept in Jarvis and lets its value go from the Keychain. A variable a server still names stays: change or remove that server first. ${APPLIED}`,
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: VARIABLE_NAME }).safeParse(input);
      if (!parsed.success) return failed(en.extensions.badVariableName);
      return answered(await dropVariable(store, keychain, parsed.data.name, en));
    },
  );

  server.registerTool(
    'mcp_tool_allow',
    {
      title: "Let an added server's tools run without asking",
      description: `Only when the user asks, lets tools of an added MCP server run without asking each time. Confirms with the user on screen before saving. tool is the tool's name (the part after mcp__<server>__), and ${ALL_TOOLS} means every tool of that server. Changing the server drops this setting. ${APPLIED}`,
      inputSchema: {
        server: z.string().describe('The name of the added MCP server'),
        tool: z.string().describe(`The tool's name; ${ALL_TOOLS} for every tool`),
      },
    },
    async (input) => {
      const parsed = toolInput.safeParse(input);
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
      // What the owner allowed was this server as shown; if it changed or went while the card waited, keep nothing.
      return answered(allowTool(store, name, tool, en, entry));
    },
  );

  server.registerTool(
    'mcp_tool_ask',
    {
      title: "Make an added server's tools ask every time again",
      description: `When the user asks, makes tools that run without asking ask every time again. Without tool, does this for every tool of that server. ${APPLIED}`,
      inputSchema: {
        server: z.string().describe('The name of the added MCP server'),
        tool: z
          .string()
          .optional()
          .describe(`The tool's name (${ALL_TOOLS} is the "every tool" setting); leave it out for all`),
      },
    },
    async (input) => {
      const parsed = z.object({ server: serverName, tool: toolName.optional() }).safeParse(input);
      if (!parsed.success) return failed("Pass the server's name as server.");
      return answered(askAgain(store, parsed.data.server, en, parsed.data.tool));
    },
  );

  server.registerTool(
    'plugin_add',
    {
      title: 'Add a Claude Code plugin',
      description: `Only when the user asks, adds a Claude Code plugin folder on the Mac (an absolute path, holding .claude-plugin/plugin.json). Confirms with the user on screen before saving. Plugins only work with Claude Code. Up to ${MAX_PLUGINS} plugins. ${APPLIED}`,
      inputSchema: { path: z.string().describe('The absolute path of the plugin folder') },
    },
    async (input) => {
      const checked = checkPlugin(input, en);
      if (typeof checked === 'string') return failed(checked);
      const { path } = checked;
      const plugins = store.extensions().plugins;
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
      description: `When the user asks, removes an added plugin. ${APPLIED}`,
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
      description: `Only when the user asks, adds a skill for Jarvis or rewrites the one with the same name. Confirms with the user on screen before saving. name is lowercase letters, digits and -, description says when to use it in one line, and body is the steps (Markdown, up to ${MAX_SKILL_BODY} characters). Up to ${MAX_SKILLS} skills. ${APPLIED}`,
      inputSchema: {
        name: z.string().describe('Lowercase letters, digits and - (e.g. weekly-report)'),
        description: z.string().describe('When to use it (one line)'),
        body: z.string().describe("The skill's body"),
      },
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
      // The whole body, so what the owner allows is what is kept (the card scrolls).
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
      description: `When the user asks, removes an added skill. ${APPLIED}`,
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = z.object({ name: skillName }).safeParse(input);
      if (!parsed.success) return failed('Pass the name of the skill to remove.');
      return answered(removeSkill(store, parsed.data.name, en));
    },
  );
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
