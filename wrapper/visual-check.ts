import { Script } from 'node:vm';

const CONTROLS = new Set(['button', 'input', 'select', 'textarea']);
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/g;
const MADE = /createElement\(\s*(['"`])(button|input|select|textarea)\1/i;
const TITLE = /createElement\(\s*(['"`])h1\1/i;

export function bareControl(html: string): string | null {
  const open: string[] = [];
  for (const match of html.matchAll(TAG)) {
    const [whole, closing, given] = match;
    if (given === undefined || whole.startsWith('<!--')) continue;
    const name = given.toLowerCase();
    if (closing) {
      const at = open.lastIndexOf(name);
      if (at >= 0) open.length = at;
      continue;
    }
    if (CONTROLS.has(name) && !open.some((it) => it.startsWith('ui-'))) return name;
    if (!VOID.has(name) && !whole.endsWith('/>')) open.push(name);
  }
  return MADE.exec(html)?.[2]?.toLowerCase() ?? null;
}

export function bareControlMessage(name: string): string {
  return `A bare <${name}> is invisible to visual_read and visual_act. Put every control in its UI SDK element (<ui-button><button>…</button></ui-button>, ui-checkbox, ui-switch, ui-select, ui-slider, ui-radio-group, ...) and draw it again. Text, tables and pictures stay plain HTML.`;
}

export function titleInVisual(html: string): boolean {
  for (const [whole, closing, given] of html.matchAll(TAG)) {
    if (!whole.startsWith('<!--') && !closing && given?.toLowerCase() === 'h1') return true;
  }
  return TITLE.test(html);
}

export const TITLE_IN_VISUAL =
  "A visual has no title of its own: show_visual's title names it, and the space shows only what is under it. Leave out the <h1> and draw it again, starting with the content.";

const SCRIPT = /<!--[\s\S]*?-->|<script(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script(?=[\s/>])[^>]*>/gi;
const CLASSIC = /^\s*(?:|text\/javascript|application\/javascript)\s*$/i;

export function scriptSyntaxError(html: string): string | null {
  let index = 0;
  for (const [whole, attributes = '', body = ''] of html.matchAll(SCRIPT)) {
    if (whole.startsWith('<!--')) continue;
    index += 1;
    if (/\bsrc\s*=/i.test(attributes)) continue;
    const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
    if (type && !CLASSIC.test(type[1] ?? type[2] ?? type[3] ?? '')) continue;
    const name = `script-${index}`;
    try {
      new Script(body, { filename: name });
    } catch (error) {
      if (!(error instanceof SyntaxError)) continue;
      const line = new RegExp(`${name}:(\\d+)`).exec(error.stack ?? '')?.[1];
      return `The visual's <script> number ${index} does not parse${line ? ` (line ${line})` : ''}: ${error.message}. Fix it and draw it again.`;
    }
  }
  return null;
}
