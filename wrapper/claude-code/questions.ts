// Turns a Claude Code permission request into one sentence the owner can answer with yes or no.
// The tool's name and raw input stay out of it.

const MAX = 120;

export function permissionQuestion(toolName: string, toolInput: unknown): string {
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === 'string' ? shorten(input[key] as string) : null);

  switch (toolName) {
    case 'Bash': {
      const what = text('description') ?? text('command');
      return what ? `コマンドを実行します（${what}）。いいですか？` : 'コマンドを実行します。いいですか？';
    }
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const path = text('file_path') ?? text('notebook_path');
      return path ? `ファイル ${path} を書き換えます。いいですか？` : 'ファイルを書き換えます。いいですか？';
    }
    case 'WebFetch': {
      const host = hostOf(input.url);
      return host ? `${host} のページを読みます。いいですか？` : 'Web のページを読みます。いいですか？';
    }
    case 'WebSearch':
      return 'Web を検索します。いいですか？';
    default:
      return `${toolName.replace(/^mcp__/, '').replace(/__/g, ' の ')} を使います。いいですか？`;
  }
}

function shorten(value: string): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX ? `${oneLine.slice(0, MAX - 1)}…` : oneLine;
}

function hostOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
