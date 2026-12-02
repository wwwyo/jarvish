// What a tool call is doing, in a few plain words for the panel ("「東京 天気」を検索"), from its name and input.
// Shared by every harness, so the panel reads the same whichever one thinks. Only the input's own fields are
// used, cut short; nothing is looked up.

/** The wrapper's own MCP server, as harnesses name its tools (`mcp__jarvis__…`). */
export const JARVIS_MCP = 'jarvis';

/** The wrapper's tools that draw on the panel: what they show is the news, so they are no "working…" step. */
const DRAWS = new Set(['show_ui', 'show_visual', 'update_visual', 'close_visual']);

/** True for a tool whose call shows on the panel by itself (a UI piece, a visual). */
export function drawsOnPanel(name: string): boolean {
  const prefix = `mcp__${JARVIS_MCP}__`;
  return name.startsWith(prefix) && DRAWS.has(name.slice(prefix.length));
}

const MAX = 48;

/** The words for a step, for example 「「東京 天気」を検索」 or 「README.md を読む」. */
export function toolLabel(name: string, input: unknown): string {
  const raw = (key: string): string => {
    const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  };
  const field = (key: string): string => clip(raw(key));
  const quoted = (text: string, then: string, otherwise: string) => (text ? `「${text}」${then}` : otherwise);

  switch (name) {
    case 'WebSearch':
      return quoted(field('query'), 'を検索', 'ウェブを検索');
    case 'WebFetch': {
      const host = hostOf(raw('url'));
      return host ? `${host} を読む` : 'ページを読む';
    }
    case 'Read':
    case 'NotebookRead':
      return withFile(raw('file_path') || raw('notebook_path'), 'を読む', 'ファイルを読む');
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return withFile(raw('file_path') || raw('notebook_path'), 'を書き換える', 'ファイルを書き換える');
    case 'Write':
      return withFile(raw('file_path'), 'を書く', 'ファイルを書く');
    case 'Grep':
    case 'Glob':
      return quoted(field('pattern'), 'を探す', 'ファイルを探す');
    case 'Bash':
      return field('description') || quoted(field('command'), 'を実行', 'コマンドを実行');
    case 'Task':
    case 'Agent':
      return field('description') || '手分けして作業';
    case 'REPL':
      return 'コードで作業';
    case 'TodoWrite':
      return 'やることを整理';
    case 'ask_owner':
      return 'あなたに聞く';
    case 'read_skill':
      return quoted(field('name'), 'のスキルを読む', 'スキルを読む');
    case 'Skill':
      return quoted(field('skill') || field('command'), 'のスキルを使う', 'スキルを使う');
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const [, server, tool] = mcp as unknown as [string, string, string];
    if (server === JARVIS_MCP) return jarvisLabel(tool, raw);
    return `${server} の ${tool}`;
  }
  return name || '作業';
}

/** The wrapper's own tools (the Mac, the browser, visuals, what the owner added). */
function jarvisLabel(tool: string, raw: (key: string) => string): string {
  if (tool === 'desktop_open') {
    if (raw('url')) return `${hostOf(raw('url')) || 'ページ'} を開く`;
    return raw('app') ? `${clip(raw('app'))} を開く` : 'アプリを開く';
  }
  if (tool === 'browser_open') return `${hostOf(raw('url')) || 'ページ'} を開く`;
  if (tool.startsWith('desktop_')) return 'Mac を操作';
  if (tool.startsWith('browser_')) return 'ブラウザを操作';
  if (tool.startsWith('visual_')) return '図を確かめる';
  if (tool.startsWith('vocabulary_')) return '聞き取る言葉を整理';
  if (tool === 'settings_open') return '設定の窓を開く';
  if (tool === 'extensions_list') return '足した MCP などを見る';
  return '設定を整える';
}

function withFile(path: string, then: string, otherwise: string): string {
  const name = path.split('/').filter(Boolean).at(-1);
  return name ? `${clip(name)} ${then}` : otherwise;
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
