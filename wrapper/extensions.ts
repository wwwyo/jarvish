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
import { ALLOW, permissionOptions } from './answers.ts';
import type { AskRequest } from './events.ts';
import { ja, type Words } from './words/index.ts';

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

/** The allowed tools in words, for the card and the list. */
function allowedText(allowed: readonly string[], w: Words): string {
  return allowed.includes(ALL_TOOLS) ? w.extensions.allTools : allowed.join(', ');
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
export function checkMcpServer(input: unknown, w: Words): McpServerEntry | string {
  const say = w.extensions;
  const parsed = v.safeParse(serverInput, input);
  if (!parsed.success) return say.badServer;
  const entry = parsed.output;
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
      ? [`${entry.name}（stdio）: ${[entry.command, ...(entry.args ?? [])].join(' ')}`]
      : [`${entry.name}（${entry.type}）: ${entry.url}`];
  const headers = Object.keys(entry.headers ?? {});
  if (headers.length > 0) lines.push(w.extensions.headers(headers));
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

/** Said in Jarvis's tool descriptions, which stay Japanese. */
const APPLIED = '次に話しかけたときから使えます（Jarvis が起動し直し、会話はそのまま続きます）。';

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
  return done(say.applied(say.allowedNow(name, what)));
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
  return done(say.applied(say.asksNow(name, tool === undefined ? say.allTools : say.tool(tool))));
}

/** The plugin folder from what was asked, or why it cannot be added. */
export function checkPlugin(input: unknown, w: Words): string | { path: string } {
  const parsed = v.safeParse(pluginInput, input);
  if (!parsed.success) return w.extensions.pluginPath;
  const { path } = parsed.output;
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
  /** The owner's words for the card, in the language they picked. */
  words(): Words;
  /** Jarvis's Claude Code skills folder, to refuse a name the owner's own skill already uses. */
  skillsFolder?: string;
}

export function registerExtensionTools(
  server: McpServer,
  { store, ask, words, skillsFolder }: ExtensionToolsDeps,
): void {
  // The card is in the owner's language; what the tools answer is for Jarvis, which reads Japanese.
  const w = words();
  const confirm = async (step: string, detail: string) =>
    (await ask({ kind: 'permission', question: w.ask(step), options: permissionOptions(w), detail })) === ALLOW;

  server.registerTool(
    'extensions_list',
    {
      title: '足した MCP サーバー・プラグイン・スキルを見る',
      description:
        '持ち主が Jarvis に足した MCP サーバー（と道具ごとの確認の有無）、Claude Code のプラグイン、スキルを文字で一覧する。持ち主の「MCP を見せて」は Claude Code の /mcp や claude.ai のコネクタではなく、これのこと。画面で見せるときは settings_open で設定の窓を開く。',
      inputSchema: {},
    },
    async () => {
      const { mcpServers, plugins, skills } = store.extensions();
      const lines = [
        'MCP サーバー:',
        ...(mcpServers.length > 0
          ? mcpServers.map(
              (entry) =>
                `- ${serverDetail(entry, ja).replace(/\n/g, ' / ')}${entry.allowed?.length ? '' : ' / 道具はすべて毎回確認'}`,
            )
          : ['- なし']),
        'プラグイン:',
        ...(plugins.length > 0 ? plugins.map((path) => `- ${path}`) : ['- なし']),
        'スキル:',
        ...(skills.length > 0 ? skills.map((skill) => `- ${skill.name}: ${skill.description}`) : ['- なし']),
      ];
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'mcp_server_set',
    {
      title: 'MCP サーバーを足す・直す',
      description: `持ち主に頼まれたときだけ、Jarvis が使う MCP サーバーを足すか、同じ名前のものを直す（渡さない項目は消える）。保存の前に持ち主へ画面で確認する。http・sse は url（と headers）、stdio は command・args・env。鍵や token の値は headers・url のクエリ・args のどこにも書かず、\${環境変数名} で書く（例: headers {"Authorization": "Bearer \${NOTION_TOKEN}"}、args ["--api-key", "\${SERVICE_API_KEY}"]）。JARVIS_ で始まる変数と Claude のサインインの変数は渡せない。stdio の env は渡す環境変数の名前の列。名前「${RESERVED_SERVER}」は使えない。${MAX_SERVERS} 個まで。${APPLIED}`,
      inputSchema: {
        name: z.string().describe('サーバーの名前（英数字と - _）'),
        type: z.enum(['http', 'sse', 'stdio']),
        url: z.string().optional(),
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${NAME} form is meant literally
        headers: z.record(z.string(), z.string()).optional().describe('鍵は ${環境変数名} で書く'),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: z.array(z.string()).optional().describe('サーバーに渡す環境変数の名前'),
      },
    },
    async (input) => {
      const entry = checkMcpServer(input, ja);
      if (typeof entry === 'string') return failed(entry);
      const before = store.extensions().mcpServers.find((server) => server.name === entry.name);
      const known = before !== undefined;
      if (!known && store.extensions().mcpServers.length >= MAX_SERVERS) {
        return failed(`MCP サーバーは ${MAX_SERVERS} 個までです。`);
      }
      const step = known ? w.step.changeServer(entry.name) : w.step.connectServer(entry.name);
      // A changed server is a new thing to trust, so the tools that ran without a question ask again.
      const dropped = before?.allowed?.length ? w.extensions.asksAgain(allowedText(before.allowed, w)) : '';
      if (!(await confirm(step, serverDetail(entry, w) + dropped))) {
        return failed('持ち主が許可しなかったので、保存していません。');
      }
      // Another server may have been added while the card waited.
      return answered(saveMcpServer(store, entry, ja));
    },
  );

  server.registerTool(
    'mcp_server_remove',
    {
      title: 'MCP サーバーを外す',
      description: `持ち主に頼まれたら、足した MCP サーバーを外す。${APPLIED}`,
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = v.safeParse(v.object({ name: serverName }), input);
      if (!parsed.success) return failed('外すサーバーの名前を渡してください。');
      return answered(removeMcpServer(store, parsed.output.name, ja));
    },
  );

  server.registerTool(
    'mcp_tool_allow',
    {
      title: '足したサーバーの道具を確認なしにする',
      description: `持ち主に頼まれたときだけ、足した MCP サーバーの道具を、毎回の確認なしで使えるようにする。保存の前に持ち主へ画面で確認する。tool は道具の名前（mcp__サーバー名__ の後ろの部分）、${ALL_TOOLS} はそのサーバーのすべての道具。サーバーを直すと、この設定は消える。${APPLIED}`,
      inputSchema: {
        server: z.string().describe('足した MCP サーバーの名前'),
        tool: z.string().describe(`道具の名前。${ALL_TOOLS} ならすべての道具`),
      },
    },
    async (input) => {
      const parsed = v.safeParse(toolInput, input);
      if (!parsed.success)
        return failed('server にサーバーの名前、tool に道具の名前（すべてなら *）を渡してください。');
      const { server: name, tool } = parsed.output;
      const entry = store.extensions().mcpServers.find((server) => server.name === name);
      if (!entry) return failed(`MCP サーバー「${name}」はありません。`);
      if (runsWithoutAsking(entry, tool)) return text(`「${name}」の道具「${tool}」は、もう確認なしで使えます。`);
      const allowed = tool === ALL_TOOLS ? [ALL_TOOLS] : [...(entry.allowed ?? []), tool];
      if (allowed.length > MAX_ALLOWED)
        return failed(`確認なしにできる道具は 1 つのサーバーで ${MAX_ALLOWED} 個までです。`);
      const what = tool === ALL_TOOLS ? w.extensions.allTools : w.extensions.tool(tool);
      if (!(await confirm(w.step.allowTools(name, what), serverDetail({ ...entry, allowed }, w)))) {
        return failed('持ち主が許可しなかったので、毎回の確認はそのままです。');
      }
      // What the owner allowed was this server as shown; if it changed or went while the card waited, keep nothing.
      return answered(allowTool(store, name, tool, ja, entry));
    },
  );

  server.registerTool(
    'mcp_tool_ask',
    {
      title: '足したサーバーの道具を毎回確認に戻す',
      description: `持ち主に頼まれたら、確認なしにした道具を、また毎回確認するように戻す。tool を渡さなければ、そのサーバーのすべての道具を戻す。${APPLIED}`,
      inputSchema: {
        server: z.string().describe('足した MCP サーバーの名前'),
        tool: z.string().optional().describe(`道具の名前（${ALL_TOOLS} は「すべての道具」の設定）。渡さなければすべて`),
      },
    },
    async (input) => {
      const parsed = v.safeParse(v.object({ server: serverName, tool: v.optional(toolName) }), input);
      if (!parsed.success) return failed('server にサーバーの名前を渡してください。');
      return answered(askAgain(store, parsed.output.server, ja, parsed.output.tool));
    },
  );

  server.registerTool(
    'plugin_add',
    {
      title: 'Claude Code のプラグインを足す',
      description: `持ち主に頼まれたときだけ、Mac にある Claude Code のプラグインのフォルダ（絶対パス、.claude-plugin/plugin.json があるもの）を足す。保存の前に持ち主へ画面で確認する。プラグインは Claude Code でだけ使える。${MAX_PLUGINS} 個まで。${APPLIED}`,
      inputSchema: { path: z.string().describe('プラグインのフォルダの絶対パス') },
    },
    async (input) => {
      const checked = checkPlugin(input, ja);
      if (typeof checked === 'string') return failed(checked);
      const { path } = checked;
      const plugins = store.extensions().plugins;
      if (plugins.includes(path)) return text(`${path} はもう足してあります。`);
      if (plugins.length >= MAX_PLUGINS) return failed(`プラグインは ${MAX_PLUGINS} 個までです。`);
      if (!(await confirm(w.step.addPlugin, path))) {
        return failed('持ち主が許可しなかったので、保存していません。');
      }
      return answered(savePlugin(store, path, ja));
    },
  );

  server.registerTool(
    'plugin_remove',
    {
      title: 'Claude Code のプラグインを外す',
      description: `持ち主に頼まれたら、足したプラグインを外す。${APPLIED}`,
      inputSchema: { path: z.string() },
    },
    async (input) => {
      const parsed = v.safeParse(pluginInput, input);
      if (!parsed.success) return failed('外すプラグインのフォルダを絶対パスで渡してください。');
      return answered(removePlugin(store, parsed.output.path, ja));
    },
  );

  server.registerTool(
    'skill_set',
    {
      title: 'スキルを足す・直す',
      description: `持ち主に頼まれたときだけ、Jarvis のスキルを足すか、同じ名前のものを書き直す。保存の前に持ち主へ画面で確認する。name は小文字の英数字と -、description はいつ使うかを 1 行で、body は手順の本文（Markdown、${MAX_SKILL_BODY} 文字まで）。${MAX_SKILLS} 個まで。${APPLIED}`,
      inputSchema: {
        name: z.string().describe('小文字の英数字と -（例: weekly-report）'),
        description: z.string().describe('いつ使うか（1 行）'),
        body: z.string().describe('スキルの本文'),
      },
    },
    async (input) => {
      const parsed = v.safeParse(skillInput, input);
      if (!parsed.success) {
        return failed(
          `name は小文字の英数字と - で 64 文字まで、description は 1 行、body は ${MAX_SKILL_BODY} 文字までで渡してください。`,
        );
      }
      const skill = parsed.output;
      if (skillsFolder && ownersSkill(skillsFolder, skill.name)) {
        return failed(
          `「${skill.name}」という名前のスキルは持ち主が自分で置いたものがあり、書き換えられません。別の名前にしてください。`,
        );
      }
      const known = store.extensions().skills.some((entry) => entry.name === skill.name);
      if (!known && store.extensions().skills.length >= MAX_SKILLS)
        return failed(`スキルは ${MAX_SKILLS} 個までです。`);
      const step = known ? w.step.rewriteSkill(skill.name) : w.step.addSkill(skill.name);
      // The whole body, so what the owner allows is what is kept (the card scrolls).
      const detail = `${skill.name}: ${skill.description}\n\n${skill.body}`;
      if (!(await confirm(step, detail))) {
        return failed('持ち主が許可しなかったので、保存していません。');
      }
      const now = store.extensions().skills;
      if (!now.some((entry) => entry.name === skill.name) && now.length >= MAX_SKILLS) {
        return failed(`スキルは ${MAX_SKILLS} 個までです。`);
      }
      store.setSkill(skill);
      return text(`スキル「${skill.name}」を保存しました。${APPLIED}`);
    },
  );

  server.registerTool(
    'skill_remove',
    {
      title: 'スキルを消す',
      description: `持ち主に頼まれたら、足したスキルを消す。${APPLIED}`,
      inputSchema: { name: z.string() },
    },
    async (input) => {
      const parsed = v.safeParse(v.object({ name: skillName }), input);
      if (!parsed.success) return failed('消すスキルの名前を渡してください。');
      return answered(removeSkill(store, parsed.output.name, ja));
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
