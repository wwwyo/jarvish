// What the owner adds to Jarvis beyond its own tools: MCP servers, Claude Code plugins and skills. They are
// kept in the wrapper, apart from the owner's own Claude Code, and edited by asking Jarvis, through the tools
// here. Adding or changing one is asked of the owner on the card first, since a page or a mail Jarvis read could
// otherwise talk it into connecting something. The harness picks the change up when the next message starts,
// restarting Claude Code (or rebuilding Pi's agent) and resuming the talk. Keys are never kept here: a server
// names the environment variables that hold them, as ${NAME}, and only those variables reach it; or the owner
// types a header's value in the settings window or on mcp_server_set's card, which keeps it in the macOS Keychain
// (mcp-secrets.ts) and only its name here. Jarvis can neither see nor set such a value.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { HEADER_NAME, onlyVariables, VARIABLE } from '../src/header-value.ts';
import { ALLOW, permissionOptions } from './answers.ts';
import type { AskRequest, AskSecret } from './events.ts';
import { areHeaderValues, MAX_SECRET_HEADERS, type McpSecrets, mcpSecrets } from './mcp-secrets.ts';
import { en, type Words } from './words/index.ts';

export interface McpServerEntry {
  name: string;
  type: 'http' | 'sse' | 'stdio';
  /** http / sse: where the server is. */
  url?: string;
  /** http / sse: request headers; a key is written as ${NAME}, never as its value. */
  headers?: Record<string, string>;
  /**
   * http / sse: the headers whose values the owner typed in the settings window, by name. The values are only in the
   * macOS Keychain (mcp-secrets.ts).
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
 * The header values the owner typed in the settings window, to keep in the Keychain: none for stdio, and none named
 * twice (as a header kept in the settings too). The reason in plain words when they cannot be kept.
 */
export function checkSecretHeaders(entry: McpServerEntry, input: unknown, w: Words): Record<string, string> | string {
  if (input === undefined || input === null) return {};
  if (!areHeaderValues(input)) return w.extensions.badSecret;
  const names = Object.keys(input);
  if (names.length === 0) return {};
  if (entry.type === 'stdio') return w.extensions.stdioNoUrl;
  const plain = new Set(Object.keys(entry.headers ?? {}).map((name) => name.toLowerCase()));
  const twice = names.find((name) => plain.has(name.toLowerCase()));
  return twice ? w.extensions.headerTwice(twice) : input;
}

/** A header whose value the owner types on mcp_server_set's card: its name, fixed text before it, a hint. */
export interface CardHeader {
  name: string;
  prefix?: string;
  hint?: string;
}

/** Fixed text before a typed value: one scheme word and a space (`Bearer `), never room for a key itself. */
const PREFIX = /^[A-Za-z][A-Za-z0-9_-]{0,30} $/;

const cardHeaderInput = z
  .array(
    z.object({
      name: z.string().regex(HEADER_NAME),
      prefix: z.string().regex(PREFIX).optional(),
      hint: oneLine(80).optional(),
    }),
  )
  .max(MAX_SECRET_HEADERS);

/**
 * The headers Jarvis asks the owner to type on the card, checked against the server: http or sse only, each named
 * once, and none also set as a plain header. The reason, for the model, when they cannot be asked for.
 */
export function checkCardHeaders(entry: McpServerEntry, input: unknown): CardHeader[] | string {
  if (input === undefined) return [];
  const parsed = cardHeaderInput.safeParse(input);
  if (!parsed.success) {
    return `Pass secretHeaders as up to ${MAX_SECRET_HEADERS} items of {name} (a header name), with prefix as one word and a space (e.g. "Bearer ") and hint as a short line.`;
  }
  const asked = parsed.data;
  if (asked.length === 0) return [];
  if (entry.type === 'stdio') return 'A stdio server takes no headers, so secretHeaders cannot be used.';
  const seen = new Set(Object.keys(entry.headers ?? {}).map((name) => name.toLowerCase()));
  for (const header of asked) {
    if (seen.has(header.name.toLowerCase())) {
      return `The header ${header.name} is given twice (in headers or secretHeaders); name it only in secretHeaders.`;
    }
    seen.add(header.name.toLowerCase());
  }
  return asked.map(({ name, prefix, hint }) => ({
    name,
    ...(prefix ? { prefix } : {}),
    ...(hint ? { hint } : {}),
  }));
}

/**
 * The header values typed on the card, with each header's fixed text before it (unless it was typed too). Empty
 * fields and fields the card did not have are left out.
 */
export function typedHeaders(asked: readonly CardHeader[], typed: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const header of asked) {
    const value = typed[header.name]?.trim();
    if (!value) continue;
    const prefix = header.prefix ?? '';
    values[header.name] = value.toLowerCase().startsWith(prefix.toLowerCase()) ? value : prefix + value;
  }
  return values;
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
  /**
   * The same, with the values typed in the card's fields (request.secrets) by name. They go only to `secrets`,
   * never into a tool's result. Without it, the card offers no fields.
   */
  askWithSecrets?(request: AskRequest): Promise<{ choice: string | null; secrets: Record<string, string> }>;
  /** The owner's words for the card, in the language they picked. */
  words(): Words;
  /** Jarvis's Claude Code skills folder, to refuse a name the owner's own skill already uses. */
  skillsFolder?: string;
  /** Where the header values the owner typed in the settings window are kept, to let them go with the server. */
  secrets?: McpSecrets;
}

export function registerExtensionTools(
  server: McpServer,
  { store, ask, askWithSecrets, words, skillsFolder, secrets = mcpSecrets }: ExtensionToolsDeps,
): void {
  // The card is in the owner's language; what the tools answer is for the model, which reads English.
  const w = words();
  const confirm = async (step: string, detail: string) =>
    (await ask({ kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail })) === ALLOW;

  server.registerTool(
    'extensions_list',
    {
      title: 'List the added MCP servers, plugins and skills',
      description:
        "Lists the MCP servers (and which of their tools run without asking), Claude Code plugins and skills the user added to Jarvis. When the user asks to see their MCP, they mean these, not Claude Code's /mcp or claude.ai's connectors. To show them on screen, open the settings window with settings_open.",
      inputSchema: {},
    },
    async () => {
      const { mcpServers, plugins, skills } = store.extensions();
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
      ];
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'mcp_server_set',
    {
      title: 'Add or change an MCP server',
      description: `Only when the user asks, adds an MCP server for Jarvis to use, or changes the one with the same name (fields not passed are dropped). Confirms with the user on screen before saving. http and sse take url (and headers); stdio takes command, args and env. Never write a key or token value in headers, the url's query or args; write \${VARIABLE_NAME} instead (e.g. headers {"Authorization": "Bearer \${NOTION_TOKEN}"}, args ["--api-key", "\${SERVICE_API_KEY}"]). When an http or sse server needs a token or key and no environment variable holds it, name the header in secretHeaders (e.g. [{"name": "Authorization", "prefix": "Bearer "}]) and leave it out of headers: the user types the value on the confirmation card itself, which keeps it only in the macOS Keychain. Never ask the user for the value in the chat, and do not send them to the settings window for it. You never see those values; the result names any header still without a value, and extensions_list names those headers as in the Keychain. A change here keeps them while the server stays at the same origin and you set no header of the same name; otherwise they are let go and the user types them again. Variables starting with JARVIS_ and Claude's sign-in variables cannot be passed. For stdio, env is the list of the names of environment variables to pass. The name "${RESERVED_SERVER}" cannot be used. Up to ${MAX_SERVERS} servers. ${APPLIED}`,
      inputSchema: {
        name: z.string().describe("The server's name (letters, digits, - and _)"),
        type: z.enum(['http', 'sse', 'stdio']),
        url: z.string().optional(),
        // The ${NAME} form is meant literally.
        headers: z.record(z.string(), z.string()).optional().describe('Write keys as ${VARIABLE_NAME}'),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.array(z.string()).optional().describe('The names of environment variables to pass to the server'),
        secretHeaders: z
          .array(
            z.object({
              name: z.string().describe("The header's name, e.g. Authorization"),
              prefix: z
                .string()
                .optional()
                .describe('Fixed text before the value: one word and a space, e.g. "Bearer "'),
              hint: z
                .string()
                .optional()
                .describe('A short hint shown in the empty field, e.g. "Notion integration token"'),
            }),
          )
          .optional()
          .describe('http / sse: headers whose values the user types on the confirmation card (kept in the Keychain)'),
      },
    },
    async ({ secretHeaders: askedInput, ...input }) => {
      const checked = checkMcpServer(input, en);
      if (typeof checked === 'string') return failed(checked);
      const asked = checkCardHeaders(checked, askedInput);
      if (typeof asked === 'string') return failed(asked);
      if (asked.length > 0 && !(secrets.available && askWithSecrets)) {
        return failed(
          'Header values cannot be typed on the card here (it needs the macOS Keychain). Write the header as ${VARIABLE_NAME} instead.',
        );
      }
      const before = store.extensions().mcpServers.find((server) => server.name === checked.name);
      const known = before !== undefined;
      // The values the owner typed stay only while the key cannot follow the server somewhere else.
      const kept = keptThrough(before, checked);
      const entry: McpServerEntry =
        kept.length > 0 ? { ...checked, secretHeaders: kept, secretsAt: before?.secretsAt ?? 0 } : checked;
      const letGo = kept.length === 0 && (before?.secretHeaders?.length ?? 0) > 0;
      if (!known && store.extensions().mcpServers.length >= MAX_SERVERS) {
        return failed(`Up to ${MAX_SERVERS} MCP servers can be added.`);
      }
      const step = known ? w.step.changeServer(entry.name) : w.step.connectServer(entry.name);
      // A changed server is a new thing to trust, so the tools that ran without a question ask again.
      const dropped =
        (before?.allowed?.length ? w.extensions.asksAgain(allowedText(before.allowed, w)) : '') +
        (letGo && before?.secretHeaders ? w.extensions.secretsLetGo(before.secretHeaders) : '');
      const detail = serverDetail(entry, w) + dropped;
      if (asked.length === 0 || !askWithSecrets) {
        if (!(await confirm(step, detail))) return failed('The user did not allow it, so nothing was saved.');
        // Another server may have been added while the card waited.
        const change = saveMcpServer(store, entry, en);
        if (change.ok && letGo) await secrets.remove(entry.name);
        return answered(change);
      }
      const fields: AskSecret[] = asked.map((header) => ({ ...header, label: w.extensions.secretField(header.name) }));
      const answer = await askWithSecrets({
        kind: 'permission',
        question: w.ask(step),
        options: permissionOptions(w),
        detail: `${detail}\n${w.extensions.typedOnCard(asked.map((header) => header.name))}`,
        secrets: fields,
      });
      if (answer.choice !== ALLOW) return failed('The user did not allow it, so nothing was saved.');
      return answered(await saveWithTyped(entry, asked, typedHeaders(asked, answer.secrets), kept, letGo, known));
    },
  );

  /**
   * Keeps the server the owner allowed with the header values they typed on the card: the values go to the Keychain
   * (with those kept from before that were not typed again), the entry keeps their names. The answer, for the model,
   * names headers only, never a value.
   */
  async function saveWithTyped(
    entry: McpServerEntry,
    asked: readonly CardHeader[],
    typed: Record<string, string>,
    kept: readonly string[],
    letGo: boolean,
    known: boolean,
  ): Promise<Change> {
    let values = typed;
    let notes = '';
    if (Object.keys(typed).length > 0 && typeof checkSecretHeaders(entry, typed, en) === 'string') {
      values = {};
      notes += ` The values typed for ${Object.keys(typed).join(', ')} were not one line of printable ASCII, so they were not kept.`;
    }
    let saved = entry;
    let keptInKeychain = false;
    if (Object.keys(values).length > 0) {
      const typedNames = new Set(Object.keys(values).map((name) => name.toLowerCase()));
      const stay = kept.filter((name) => !typedNames.has(name.toLowerCase()));
      const earlier = stay.length > 0 ? ((await secrets.read(entry.name)) ?? {}) : {};
      const merged: Record<string, string> = {};
      for (const name of stay) if (earlier[name] !== undefined) merged[name] = earlier[name];
      Object.assign(merged, values);
      if (await secrets.save(entry.name, merged)) {
        saved = { ...entry, secretHeaders: Object.keys(merged), secretsAt: Date.now() };
        keptInKeychain = true;
      } else {
        notes += ` The Keychain did not keep the values typed for ${Object.keys(values).join(', ')}.`;
      }
    }
    const change = saveMcpServer(store, saved, en);
    if (!change.ok) {
      // Nothing saved: a new server's typed values go too.
      if (keptInKeychain && !known) await secrets.remove(entry.name);
      return change;
    }
    if (letGo && !keptInKeychain) await secrets.remove(entry.name);
    const have = new Set((saved.secretHeaders ?? []).map((name) => name.toLowerCase()));
    const missing = asked.filter((header) => !have.has(header.name.toLowerCase())).map((header) => header.name);
    if (keptInKeychain)
      notes = ` The values the user typed for ${Object.keys(values).join(', ')} are kept in the macOS Keychain.${notes}`;
    if (missing.length > 0) {
      notes += ` Still without a value: ${missing.join(', ')}. The user can type it in the settings window (open it with settings_open); do not ask for it in the chat.`;
    }
    return { ok: true, message: change.message + notes };
  }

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
