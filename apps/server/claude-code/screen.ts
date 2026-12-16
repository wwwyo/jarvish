const KEEP = 64 * 1024;
// oxlint-disable-next-line no-control-regex -- The point is to find control characters.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// oxlint-disable-next-line no-control-regex -- The point is to find control characters.
const CURSOR_MOVE = /\u001b\[\d*[CG]|\u001b[78]/g;
const SIGN_IN_URL = /https:\/\/(?:claude\.ai|claude\.com|console\.anthropic\.com)\/[^\s"'<>]*oauth[^\s"'<>]*/;

export class Screen {
  #raw = '';

  append(data: string): void {
    this.#raw = (this.#raw + data).slice(-KEEP);
  }

  text(): string {
    return stripAnsi(this.#raw);
  }

  signInUrl(): string | null {
    return signInUrl(this.text());
  }
}

export function signInUrl(text: string): string | null {
  return SIGN_IN_URL.exec(text)?.[0] ?? null;
}

export function stripAnsi(text: string): string {
  // oxlint-disable-next-line jarvish/no-comments
  // Claude Code moves the cursor between words instead of printing spaces; each move reads as a space.
  return text.replace(CURSOR_MOVE, ' ').replace(ANSI, '');
}
