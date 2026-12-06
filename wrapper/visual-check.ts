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
