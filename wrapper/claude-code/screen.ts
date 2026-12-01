// What Claude Code last drew in its hidden terminal. Nobody is shown it; the harness reads it only for what
// no hook tells: a sign-in link, why the process will not start, and Code Mode's one-time question.

const KEEP = 64 * 1024;
// CSI and OSC sequences, then any other single escape.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find control characters
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const SIGN_IN_URL = /https:\/\/(?:claude\.ai|claude\.com|console\.anthropic\.com)\/[^\s"'<>]*oauth[^\s"'<>]*/;

export class Screen {
  #raw = '';

  append(data: string): void {
    this.#raw = (this.#raw + data).slice(-KEEP);
  }

  /** The kept output without colours and cursor moves. */
  text(): string {
    return stripAnsi(this.#raw);
  }

  /**
   * Code Mode's one-time question (its first session asks before turning it on): the keys that pick yes and no,
   * when the question is on screen and its options can be read.
   */
  codeModeOptIn(): { yes: string; no: string | null } | null {
    return codeModeOptIn(this.text());
  }

  /** Whether anything about Code Mode is on screen, read or not. */
  mentionsCodeMode(): boolean {
    return /code mode/i.test(this.text());
  }

  /** The sign-in link Claude Code printed, if it is waiting for one. */
  signInUrl(): string | null {
    return SIGN_IN_URL.exec(this.text())?.[0] ?? null;
  }
}

const OPTION = /^\s*(?:[❯>›]\s*)?([1-9])[.)]\s+(.+?)\s*$/;

export function codeModeOptIn(text: string): { yes: string; no: string | null } | null {
  const at = text.search(/code mode/i);
  if (at === -1) return null;
  let yes: string | null = null;
  let no: string | null = null;
  for (const line of text.slice(at).split(/\r?\n/)) {
    const option = OPTION.exec(line);
    if (!option?.[1] || !option[2]) continue;
    if (!yes && /turn on code mode/i.test(option[2])) yes = option[1];
    else if (!no && /^no\b|not now|without code mode|keep .*off/i.test(option[2])) no = option[1];
  }
  return yes ? { yes, no } : null;
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}
