// What `claude auth login` draws in its hidden terminal (sign-in.ts). Nobody is shown it; it is read only for
// the sign-in link the app opens in the browser.

const KEEP = 64 * 1024;
// CSI and OSC sequences, then any other single escape.
// oxlint-disable-next-line no-control-regex -- The point is to find control characters.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// Moving the cursor forward or to a column (CSI n C, CSI n G), and saving or restoring it (ESC 7, ESC 8).
// oxlint-disable-next-line no-control-regex -- The point is to find control characters.
const CURSOR_MOVE = /\u001b\[\d*[CG]|\u001b[78]/g;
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
    return signInUrl(this.text());
  }
}

/** The first sign-in link in the text. */
export function signInUrl(text: string): string | null {
  return SIGN_IN_URL.exec(text)?.[0] ?? null;
}

export function stripAnsi(text: string): string {
  // Claude Code moves the cursor between words instead of printing spaces; each move reads as a space.
  return text.replace(CURSOR_MOVE, ' ').replace(ANSI, '');
}
