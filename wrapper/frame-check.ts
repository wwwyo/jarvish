import { Script } from 'node:vm';

const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/g;
const TITLE = /createElement\(\s*(['"`])h1\1/i;

export function titleInFrame(html: string): boolean {
  for (const [whole, closing, given] of html.matchAll(TAG)) {
    if (!whole.startsWith('<!--') && !closing && given?.toLowerCase() === 'h1') return true;
  }
  return TITLE.test(html);
}

export const TITLE_IN_FRAME =
  "A frame has no title of its own: frame_add's title names it, and the reply shows only what is under it. Leave out the <h1> and draw it again, starting with the content.";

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
      return `The frame's <script> number ${index} does not parse${line ? ` (line ${line})` : ''}: ${error.message}. Fix it and draw it again.`;
    }
  }
  return null;
}
