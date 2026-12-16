import { connectorName, JARVIS_MCP } from './control/control.ts';
import type { Words } from './words/index.ts';

const DRAWS = new Set(['frame_add', 'frame_change', 'frame_remove', 'conversation_react']);

export function drawsOnPanel(name: string): boolean {
  const prefix = `mcp__${JARVIS_MCP}__`;
  return name.startsWith(prefix) && DRAWS.has(name.slice(prefix.length));
}

const MAX = 48;

export function toolLabel(name: string, input: unknown, w: Words): string {
  const raw = (key: string): string => {
    const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  };
  const field = (key: string): string => clip(raw(key));
  const or = (text: string, words: (text: string) => string, otherwise: string) => (text ? words(text) : otherwise);
  const l = w.label;

  switch (name) {
    case 'WebSearch':
      return or(field('query'), l.search, l.searchWeb);
    case 'WebFetch':
      return or(hostOf(raw('url')), l.read, l.readPage);
    case 'Read':
    case 'NotebookRead':
      return or(fileName(raw('file_path') || raw('notebook_path')), l.read, l.readFile);
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return or(fileName(raw('file_path') || raw('notebook_path')), l.edit, l.editFile);
    case 'Write':
      return or(fileName(raw('file_path')), l.write, l.writeFile);
    case 'Grep':
    case 'Glob':
      return or(field('pattern'), l.find, l.findFiles);
    case 'Bash':
      return field('description') || or(field('command'), l.run, l.runCommand);
    case 'Task':
    case 'Agent':
      return field('description') || l.split;
    case 'REPL':
      return l.code;
    case 'TodoWrite':
      return l.todos;
    case 'ask_owner':
      return l.askYou;
    case 'read_skill':
      return or(field('name'), l.readSkill, l.readSkills);
    case 'Skill':
      return or(field('skill') || field('command'), l.useSkill, l.useSkills);
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const [, server, tool] = mcp as unknown as [string, string, string];
    if (server !== JARVIS_MCP) return l.tool(connectorName(server), tool);
    const owner = /^(.+?)__(.+)$/.exec(tool);
    if (owner) return l.tool(owner[1] as string, owner[2] as string);
    return jarvisLabel(tool, raw, w);
  }
  return name || l.working;
}

function jarvisLabel(tool: string, raw: (key: string) => string, w: Words): string {
  const l = w.label;
  if (tool === 'open_url' || tool === 'mac_browser_navigate') return l.open(hostOf(raw('url')) || l.aPage);
  if (tool === 'mac_launch_app') return l.open(raw('name') ? clip(raw('name')) : l.anApp);
  if (tool.startsWith('mac_browser_')) return l.browser;
  if (tool.startsWith('mac_')) return l.mac;
  if (tool.startsWith('frame_')) return l.frame;
  if (tool === 'space_list' || tool === 'space_read') return l.spaces;
  if (tool.startsWith('vocabulary_')) return l.vocabulary;
  if (tool === 'settings_open') return l.settings;
  if (tool === 'conversation_clear') return l.clear;
  if (tool === 'conversation_compact') return l.compact;
  if (tool === 'microphone_mute') return l.mute;
  if (tool === 'extensions_list') return l.extensions;
  if (tool === 'debug_restart') return l.restart;
  if (tool === 'debug_logs') return l.logs;
  if (tool === 'debug_check') return l.check(raw('script') || 'check');
  return l.tune;
}

function fileName(path: string): string {
  const name = path.split('/').filter(Boolean).at(-1);
  return name ? clip(name) : '';
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function clip(text: string): string {
  return text.length > MAX ? `${text.slice(0, MAX - 1)}…` : text;
}
