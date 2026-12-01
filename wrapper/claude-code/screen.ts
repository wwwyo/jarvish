// What Claude Code last drew in its hidden terminal. Nobody is shown it; the harness reads it only for what
// no hook tells: a sign-in link, or why the process will not start.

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

  /** The sign-in link Claude Code printed, if it is waiting for one. */
  signInUrl(): string | null {
    return SIGN_IN_URL.exec(this.text())?.[0] ?? null;
  }
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}
