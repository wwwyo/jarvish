// What Claude Code last drew in its hidden terminal. Nobody is shown it; the harness reads it only for what
// no hook tells: a sign-in link, why the process will not start, the folder-trust question and Code Mode's
// one-time question.

const KEEP = 64 * 1024;
// CSI and OSC sequences, then any other single escape.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find control characters
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// Moving the cursor forward or to a column (CSI n C, CSI n G), and saving or restoring it (ESC 7, ESC 8).
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find control characters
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

  /**
   * Code Mode's one-time question (its first session asks before turning it on): the keys that pick yes and no,
   * when the question is on screen and its options can be read, numbered or not.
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
    return signInUrl(this.text());
  }

  /** The folder-trust question, when it is on screen and its options can be read. */
  trustPrompt(): TrustPrompt | null {
    return trustPrompt(this.text());
  }
}

/** The first sign-in link in the text. */
export function signInUrl(text: string): string | null {
  return SIGN_IN_URL.exec(text)?.[0] ?? null;
}

/** The keys that move the folder-trust question's cursor to its "yes" and pick it. */
export interface TrustPrompt {
  yes: string;
}

const CHOICE = /^\s*([❯>›])?\s*(?:[1-9][.)]\s*)?(.+?)\s*$/;
const DOWN = '\u001b[B';
const UP = '\u001b[A';

/**
 * Claude Code's "do you trust this folder" question, asked the first time it starts in a folder. Its options carry
 * no numbers, so the cursor is moved from where it is (the line with ❯) to "Yes, I trust this folder" with the
 * arrow keys, then Enter picks it.
 */
export function trustPrompt(text: string): TrustPrompt | null {
  const at = text.search(/trust this folder|Quick safety check/i);
  if (at === -1) return null;
  const options: { selected: boolean; label: string }[] = [];
  for (const line of text.slice(at).split(/\r?\n/)) {
    const choice = CHOICE.exec(line);
    if (!choice?.[2]) continue;
    if (/^(?:no, exit|yes, i trust this folder)$/i.test(choice[2])) {
      options.push({ selected: choice[1] !== undefined, label: choice[2] });
    }
  }
  // The question may be drawn more than once; read its last drawing.
  const last = options.slice(-2);
  const yes = last.findIndex((option) => /^yes/i.test(option.label));
  const selected = last.findIndex((option) => option.selected);
  if (last.length !== 2 || yes === -1 || selected === -1) return null;
  const moves = yes - selected;
  return { yes: `${(moves >= 0 ? DOWN : UP).repeat(Math.abs(moves))}\r` };
}

const OPTION = /^\s*(?:[❯>›]\s*)?([1-9])[.)]\s+(.+?)\s*$/;
const CODE_MODE_YES = /turn on code mode/i;
const CODE_MODE_NO = /^no\b|not now|without code mode|keep .*off/i;

/**
 * Code Mode's one-time question: the keys that pick yes and no. Numbered options are picked by their number;
 * options drawn without numbers (as on its first-run screen) are reached with the arrow keys from the line with
 * ❯, then Enter, like the folder-trust question.
 */
export function codeModeOptIn(text: string): { yes: string; no: string | null } | null {
  const at = text.search(/code mode/i);
  if (at === -1) return null;
  const lines = text.slice(at).split(/\r?\n/);
  let yes: string | null = null;
  let no: string | null = null;
  for (const line of lines) {
    const option = OPTION.exec(line);
    if (!option?.[1] || !option[2]) continue;
    if (!yes && CODE_MODE_YES.test(option[2])) yes = option[1];
    else if (!no && CODE_MODE_NO.test(option[2])) no = option[1];
  }
  if (yes) return { yes, no };
  return unnumberedOptIn(lines);
}

function unnumberedOptIn(lines: readonly string[]): { yes: string; no: string | null } | null {
  const options: { selected: boolean; yes: boolean }[] = [];
  for (const line of lines) {
    const choice = CHOICE.exec(line);
    if (!choice?.[2]) continue;
    const isYes = CODE_MODE_YES.test(choice[2]);
    if (isYes || CODE_MODE_NO.test(choice[2])) options.push({ selected: choice[1] !== undefined, yes: isYes });
  }
  // The question may be drawn more than once; read its last drawing: the last yes and the no next to it.
  const at = options.findLastIndex((option) => option.yes);
  if (at === -1) return null;
  const after = options[at + 1];
  const before = options[at - 1];
  const drawing =
    after && !after.yes
      ? options.slice(at, at + 2)
      : before && !before.yes
        ? options.slice(at - 1, at + 1)
        : options.slice(at, at + 1);
  const selected = drawing.findIndex((option) => option.selected);
  if (selected === -1) return null;
  const keys = (to: number) => `${(to >= selected ? DOWN : UP).repeat(Math.abs(to - selected))}\r`;
  const noAt = drawing.findIndex((option) => !option.yes);
  return { yes: keys(drawing.findIndex((option) => option.yes)), no: noAt === -1 ? null : keys(noAt) };
}

export function stripAnsi(text: string): string {
  // Claude Code moves the cursor between words instead of printing spaces; each move reads as a space.
  return text.replace(CURSOR_MOVE, ' ').replace(ANSI, '');
}
