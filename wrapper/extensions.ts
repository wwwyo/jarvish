// What the owner adds to Jarvis beyond its own tools: MCP servers, Claude Code plugins and skills. They are
// kept in the wrapper, apart from the owner's own Claude Code, and edited by asking Jarvis, through the tools
// here. Adding or changing one is asked of the owner on the card first, since a page or a mail Jarvis read could
// otherwise talk it into connecting something. The harness picks the change up when the next message starts,
// restarting Claude Code (or rebuilding Pi's agent) and resuming the talk. Keys are never kept here: a server
// names the environment variables that hold them, as ${NAME}, and only those variables reach it.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as v from 'valibot';
import { z } from 'zod';
import type { AskRequest } from './events.ts';

export interface McpServerEntry {
  name: string;
  type: 'http' | 'sse' | 'stdio';
  /** http / sse: where the server is. */
  url?: string;
  /** http / sse: request headers; a key is written as ${NAME}, never as its value. */
  headers?: Record<string, string>;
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

/** The words of a server's detail: the card's are in the app's language, the list's are for the model. */
interface DetailWords {
  headers: string;
  variables: string;
  allowed: string;
  all: string;
  /** The brackets around a server's type. */
  type: [string, string];
}
const CARD_WORDS: DetailWords = {
  headers: 'ヘッダー',
  variables: '渡す環境変数',
  allowed: '確認なしで使う道具',
  all: 'すべての道具',
  type: ['（', '）'],
};
const MODEL_WORDS: DetailWords = {
  headers: 'headers',
  variables: 'environment variables passed',
  allowed: 'tools that run without asking',
  all: 'every tool',
  type: [' (', ')'],
};

/** The allowed tools in words, for the card and the list. */
function allowedText(allowed: readonly string[], words = CARD_WORDS): string {
  return allowed.includes(ALL_TOOLS) ? words.all : allowed.join(', ');
}
const MAX_SKILL_BODY = 20_000;
/** A header with one of these names carries a key, so its value must name a variable instead. */
const SECRET_HEADER = /auth|token|key|secret|cookie|session|password/i;
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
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

/** Whether a value holding a key is written only as ${NAME}s (after an optional scheme such as Bearer). */
function onlyVariables(value: string): boolean {
  if (!value.match(VARIABLE)) return false;
  return (
    value
      .replace(VARIABLE, '')
      .replace(/^\s*(?:Bearer|Basic|Token|Bot)\b/i, '')
      .trim() === ''
  );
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

const name = (pattern: RegExp, max: number) =>
  v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(max), v.regex(pattern, 'name'));
const oneLine = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max), v.regex(/^[^\r\n\t]*$/, 'one line'));
const serverName = name(/^[A-Za-z0-9_-]+$/, 40);
const skillName = name(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 64);
const variableName = v.pipe(v.string(), v.regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'variable'), v.maxLength(80));

const serverInput = v.object({
  name: serverName,
  type: v.picklist(['http', 'sse', 'stdio']),
  url: v.optional(v.pipe(oneLine(2000), v.url())),
  headers: v.optional(v.record(v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,80}$/)), oneLine(2000))),
  command: v.optional(oneLine(500)),
  args: v.optional(v.pipe(v.array(oneLine(2000)), v.maxLength(40))),
  env: v.optional(v.pipe(v.array(variableName), v.maxLength(20))),
});
const toolName = v.pipe(v.string(), v.trim(), v.regex(/^(?:\*|[A-Za-z0-9_.-]{1,128})$/, 'tool'));
const toolInput = v.object({ server: serverName, tool: toolName });
const pluginInput = v.object({ path: v.pipe(oneLine(1000), v.check(isAbsolute, 'absolute')) });
const skillInput = v.object({
  name: skillName,
  description: oneLine(1024),
  body: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_SKILL_BODY)),
});

/** Checks an MCP server the owner asked for; the reason in plain words when it cannot be kept. */
export function checkMcpServer(input: unknown): McpServerEntry | string {
  const parsed = v.safeParse(serverInput, input);
  if (!parsed.success) {
    return 'Pass name as letters, digits, - and _ (up to 40 characters), type as http, sse or stdio, and url as a URL.';
  }
  const entry = parsed.output;
  if (entry.name === RESERVED_SERVER)
    return `"${RESERVED_SERVER}" is the name of Jarvis's own server and cannot be used.`;
  if (entry.type === 'stdio') {
    if (!entry.command) return 'A stdio server needs command (the command that starts it).';
    if (entry.url || entry.headers) return 'A stdio server takes no url or headers.';
    return checkedVariables({
      name: entry.name,
      type: 'stdio',
      command: entry.command,
      args: entry.args ?? [],
      env: entry.env ?? [],
    });
  }
  if (!entry.url) return `A ${entry.type} server needs url.`;
  if (!/^https?:\/\//.test(entry.url)) return 'url must be http or https.';
  const url = new URL(entry.url);
  if (url.username || url.password) {
    return `Don't write a user name or password in url; write them in headers as \${VARIABLE_NAME} (e.g. Authorization: Bearer \${SERVICE_TOKEN}).`;
  }
  if (entry.command || entry.args || entry.env) return `A ${entry.type} server takes no command, args or env.`;
  for (const [header, value] of Object.entries(entry.headers ?? {})) {
    if (SECRET_HEADER.test(header) && !onlyVariables(value)) {
      return `Don't write the key in header ${header} as it is; write it as \${VARIABLE_NAME} (e.g. Bearer \${NOTION_TOKEN}).`;
    }
  }
  return checkedVariables({ name: entry.name, type: entry.type, url: entry.url, headers: entry.headers ?? {} });
}

/** The last checks, for every type: no key written as it is, and no variable that is never passed on. */
function checkedVariables(entry: McpServerEntry): McpServerEntry | string {
  const written = keyWrittenOut(entry);
  if (written) {
    return `Don't write the key in ${written} as it is; write it as \${VARIABLE_NAME} (e.g. \${SERVICE_API_KEY}).`;
  }
  const refused = variablesOf(entry).filter((variable) => !passesToServer(variable));
  if (refused.length > 0) return `Jarvis's own variables cannot be passed to a server: ${refused.join(', ')}.`;
  return entry;
}

/** The environment variables a server reads: those its url, headers and arguments name, and its env. */
export function variablesOf(entry: McpServerEntry): string[] {
  const names = new Set(entry.env ?? []);
  const texts = [entry.url ?? '', entry.command ?? '', ...(entry.args ?? []), ...Object.values(entry.headers ?? {})];
  for (const text of texts) for (const match of text.matchAll(VARIABLE)) if (match[1]) names.add(match[1]);
  return [...names];
}

/** What the card (or the list) shows of a server: what will really be reached or run. Never spoken. */
export function serverDetail(entry: McpServerEntry, words = CARD_WORDS): string {
  const lines =
    entry.type === 'stdio'
      ? [`${entry.name}${words.type[0]}stdio${words.type[1]}: ${[entry.command, ...(entry.args ?? [])].join(' ')}`]
      : [`${entry.name}${words.type[0]}${entry.type}${words.type[1]}: ${entry.url}`];
  const headers = Object.keys(entry.headers ?? {});
  if (headers.length > 0) lines.push(`${words.headers}: ${headers.join(', ')}`);
  const variables = variablesOf(entry);
  if (variables.length > 0) lines.push(`${words.variables}: ${variables.join(', ')}`);
  if (entry.allowed && entry.allowed.length > 0) lines.push(`${words.allowed}: ${allowedText(entry.allowed, words)}`);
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

export interface ExtensionToolsDeps {
  store: ExtensionsStore;
  /** Asks the owner on the card; the option id they picked, or null. */
  ask(request: AskRequest): Promise<string | null>;
  /** Jarvis's Claude Code skills folder, to refuse a name the owner's own skill already uses. */
  skillsFolder?: string;
}

const ALLOW = 'allow';
const CONFIRM = [
  { id: ALLOW, label: '許可' },
  { id: 'deny', label: '許可しない' },
];
const APPLIED = 'It takes effect from the next message (Jarvis restarts, and the conversation carries on).';

export function registerExtensionTools(server: McpServer, { store, ask, skillsFolder }: ExtensionToolsDeps): void {
  const confirm = async (question: string, detail: string) =>
    (await ask({ kind: 'permission', question, options: CONFIRM, detail })) === ALLOW;

  server.registerTool(
    'extensions_list',
    {
      title: 'List the added MCP servers, plugins and skills',
      description: 'Lists the MCP servers, Claude Code plugins and skills the user added to Jarvis.',
      inputSchema: {},
    },
    async () => {
      const { mcpServers, plugins, skills } = store.extensions();
      const lines = [
        'MCP servers:',
        ...(mcpServers.length > 0
          ? mcpServers.map((entry) => `- ${serverDetail(entry, MODEL_WORDS).replace(/\n/g, ' / ')}`)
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
      description: `Only when the user asks, adds an MCP server for Jarvis to use, or changes the one with the same name (fields not passed are dropped). Confirms with the user on screen before saving. http and sse take url (and headers); stdio takes command, args and env. Never write a key or token value in headers, the url's query or args; write \${VARIABLE_NAME} instead (e.g. headers {"Authorization": "Bearer \${NOTION_TOKEN}"}, args ["--api-key", "\${SERVICE_API_KEY}"]). Variables starting with JARVIS_ and Claude's sign-in variables cannot be passed. For stdio, env is the list of the names of environment variables to pass. The name "${RESERVED_SERVER}" cannot be used. Up to ${MAX_SERVERS} servers. ${APPLIED}`,
      inputSchema: {
        name: z.string().describe("The server's name (letters, digits, - and _)"),
        type: z.enum(['http', 'sse', 'stdio']),
        url: z.string().optional(),
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${NAME} form is meant literally
        headers: z.record(z.string(), z.string()).optional().describe('Write keys as ${VARIABLE_NAME}'),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.array(z.string()).optional().describe('The names of environment variables to pass to the server'),
      },
    },
    async (input) => {
      const entry = checkMcpServer(input);
      if (typeof entry === 'string') return failed(entry);
      const before = store.extensions().mcpServers.find((server) => server.name === entry.name);
      const known = before !== undefined;
      if (!known && store.extensions().mcpServers.length >= MAX_SERVERS) {
        return failed(`Up to ${MAX_SERVERS} MCP servers can be added.`);
      }
      const verb = known ? '直します' : 'つなぎます';
      // A changed server is a new thing to trust, so the tools that ran without a question ask again.
      const dropped = before?.allowed?.length
        ? `\n確認なしで使っていた道具（${allowedText(before.allowed)}）は、また毎回確認するようになります。`
        : '';
      if (!(await confirm(`MCP サーバー「${entry.name}」を${verb}。いいですか？`, serverDetail(entry) + dropped))) {
        return failed('The user did not allow it, so nothing was saved.');
      }
      // Another server may have been added while the card waited.
      const now = store.extensions().mcpServers;
      if (!now.some((server) => server.name === entry.name) && now.length >= MAX_SERVERS) {
        return failed(`Up to ${MAX_SERVERS} MCP servers can be added.`);
      }
      store.setMcpServer(entry);
      return text(`Saved MCP server "${entry.name}". ${APPLIED}`);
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
      const parsed = v.safeParse(v.object({ name: serverName }), input);
      if (!parsed.success) return failed('Pass the name of the server to remove.');
      return store.removeMcpServer(parsed.output.name)
        ? text(`Removed MCP server "${parsed.output.name}". ${APPLIED}`)
        : failed(`There is no MCP server "${parsed.output.name}".`);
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
      const parsed = v.safeParse(toolInput, input);
      if (!parsed.success)
        return failed("Pass the server's name as server and the tool's name as tool (* for every tool).");
      const { server: name, tool } = parsed.output;
      const entry = store.extensions().mcpServers.find((server) => server.name === name);
      if (!entry) return failed(`There is no MCP server "${name}".`);
      if (runsWithoutAsking(entry, tool)) return text(`Tool "${tool}" of "${name}" already runs without asking.`);
      const allowed = tool === ALL_TOOLS ? [ALL_TOOLS] : [...(entry.allowed ?? []), tool];
      if (allowed.length > MAX_ALLOWED)
        return failed(`Up to ${MAX_ALLOWED} tools of one server can run without asking.`);
      const what = tool === ALL_TOOLS ? 'すべての道具' : `道具「${tool}」`;
      const question = `MCP サーバー「${name}」の${what}を、今後は確認なしで使えるようにします。いいですか？`;
      if (!(await confirm(question, serverDetail({ ...entry, allowed })))) {
        return failed('The user did not allow it, so it still asks every time.');
      }
      // What the owner allowed was this server as shown; if it changed or went while the card waited, keep nothing.
      const now = store.extensions().mcpServers.find((server) => server.name === name);
      if (!now || !sameServer(now, entry)) {
        return failed(`MCP server "${name}" changed while waiting for the user, so nothing was saved.`);
      }
      const merged = tool === ALL_TOOLS ? [ALL_TOOLS] : [...new Set([...(now.allowed ?? []), tool])];
      store.setMcpServer({ ...now, allowed: merged });
      return text(
        `${tool === ALL_TOOLS ? 'Every tool' : `Tool "${tool}"`} of "${name}" now runs without asking. ${APPLIED}`,
      );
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
      const parsed = v.safeParse(v.object({ server: serverName, tool: v.optional(toolName) }), input);
      if (!parsed.success) return failed("Pass the server's name as server.");
      const { server: name, tool } = parsed.output;
      const entry = store.extensions().mcpServers.find((server) => server.name === name);
      if (!entry) return failed(`There is no MCP server "${name}".`);
      const allowed = entry.allowed ?? [];
      const kept = tool === undefined ? [] : allowed.filter((allowedTool) => allowedTool !== tool);
      if (kept.length === allowed.length) {
        return text(
          tool === undefined || !allowed.includes(ALL_TOOLS)
            ? `${tool === undefined ? 'The tools' : `Tool "${tool}"`} of "${name}" already ask every time.`
            : `Every tool of "${name}" runs without asking. To undo that, pass ${ALL_TOOLS} as tool or leave tool out.`,
        );
      }
      const { allowed: _dropped, ...rest } = entry;
      store.setMcpServer(kept.length > 0 ? { ...rest, allowed: kept } : rest);
      return text(
        `${tool === undefined ? 'Every tool' : `Tool "${tool}"`} of "${name}" asks every time again. ${APPLIED}`,
      );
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
      const parsed = v.safeParse(pluginInput, input);
      if (!parsed.success) return failed('Pass the plugin folder as an absolute path.');
      const { path } = parsed.output;
      if (!existsSync(join(path, '.claude-plugin', 'plugin.json'))) {
        return failed(`No plugin (.claude-plugin/plugin.json) found at ${path}.`);
      }
      const plugins = store.extensions().plugins;
      if (plugins.includes(path)) return text(`${path} is already added.`);
      if (plugins.length >= MAX_PLUGINS) return failed(`Up to ${MAX_PLUGINS} plugins can be added.`);
      if (!(await confirm('Claude Code のプラグインを足します。いいですか？', path))) {
        return failed('The user did not allow it, so nothing was saved.');
      }
      const now = store.extensions().plugins;
      if (!now.includes(path) && now.length >= MAX_PLUGINS) return failed(`Up to ${MAX_PLUGINS} plugins can be added.`);
      store.addPlugin(path);
      return text(`Added plugin ${path}. ${APPLIED}`);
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
      const parsed = v.safeParse(pluginInput, input);
      if (!parsed.success) return failed('Pass the folder of the plugin to remove as an absolute path.');
      return store.removePlugin(parsed.output.path)
        ? text(`Removed plugin ${parsed.output.path}. ${APPLIED}`)
        : failed(`Plugin ${parsed.output.path} is not added.`);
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
      const parsed = v.safeParse(skillInput, input);
      if (!parsed.success) {
        return failed(
          `Pass name as lowercase letters, digits and - (up to 64 characters), description as one line, and body up to ${MAX_SKILL_BODY} characters.`,
        );
      }
      const skill = parsed.output;
      if (skillsFolder && ownersSkill(skillsFolder, skill.name)) {
        return failed(
          `The user placed a skill named "${skill.name}" themselves, and it cannot be rewritten. Use another name.`,
        );
      }
      const known = store.extensions().skills.some((entry) => entry.name === skill.name);
      if (!known && store.extensions().skills.length >= MAX_SKILLS)
        return failed(`Up to ${MAX_SKILLS} skills can be added.`);
      const verb = known ? '書き直します' : '足します';
      // The whole body, so what the owner allows is what is kept (the card scrolls).
      const detail = `${skill.name}: ${skill.description}\n\n${skill.body}`;
      if (!(await confirm(`スキル「${skill.name}」を${verb}。いいですか？`, detail))) {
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
      const parsed = v.safeParse(v.object({ name: skillName }), input);
      if (!parsed.success) return failed('Pass the name of the skill to remove.');
      return store.removeSkill(parsed.output.name)
        ? text(`Removed skill "${parsed.output.name}". ${APPLIED}`)
        : failed(`There is no skill "${parsed.output.name}".`);
    },
  );
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
