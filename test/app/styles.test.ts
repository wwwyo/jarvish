import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const STYLES = new URL('../../app/styles.css', import.meta.url);
const DESIGN = new URL('../../design.md', import.meta.url);

const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;
const NAMED_COLORS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
  cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray
  darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
  darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
  firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred
  midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
  rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue
  slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white
  whitesmoke yellow yellowgreen accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas
  canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext
  visitedtext`.split(/\s+/),
);
const PALETTE = /^--(?:black|white|[a-z]+-\d+)$/;

interface Declaration {
  rule: string;
  line: number;
  text: string;
}

function declarations(css: string): Declaration[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const rules: string[] = [];
  const found: Declaration[] = [];
  let start = 0;
  for (let at = 0; at < plain.length; at++) {
    const char = plain[at];
    if (char === '{') {
      rules.push(plain.slice(start, at).trim());
      start = at + 1;
    } else if (char === ';' || char === '}') {
      const text = plain.slice(start, at).trim();
      if (text) found.push({ rule: rules.at(-1) ?? '', line: plain.slice(0, at).split('\n').length, text });
      if (char === '}') rules.pop();
      start = at + 1;
    }
  }
  return found;
}

function writesColor(declaration: string): boolean {
  const value = declaration.slice(declaration.indexOf(':') + 1).replace(/"[^"]*"|'[^']*'|url\([^)]*\)|--[\w-]+/g, ' ');
  if (COLOR_FUNCTION.test(value) || HEX.test(value)) return true;
  return value
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => NAMED_COLORS.has(word));
}

function cssBlock(markdown: string, heading: string): string {
  const section = markdown.split(/^## /m).find((part) => part.startsWith(`${heading}\n`)) ?? '';
  return section.match(/```css\n([\s\S]*?)\n```/)?.[1] ?? '';
}

describe('the app styles', () => {
  const css = readFileSync(STYLES, 'utf8');
  const design = readFileSync(DESIGN, 'utf8');
  const head = `${cssBlock(design, 'Tokens')}\n\n${cssBlock(design, 'Components')}\n`;
  const tokens = new Set(
    declarations(cssBlock(design, 'Tokens'))
      .map((it) => it.text.split(':')[0]?.trim() ?? '')
      .filter((name) => name.startsWith('--')),
  );

  it('opens with the Tokens and Components blocks of design.md, word for word', () => {
    expect(cssBlock(design, 'Tokens')).not.toBe('');
    expect(css.slice(0, head.length)).toBe(head);
  });

  it('writes no color of its own after them, so every color is a token of design.md', () => {
    const offHead = head.split('\n').length - 1;
    const written = declarations(css.slice(head.length))
      .filter((it) => writesColor(it.text))
      .map((it) => `${it.line + offHead}: ${it.rule} { ${it.text} }`);
    expect(written).toEqual([]);
  });

  it('uses only the palette tokens design.md names', () => {
    const unnamed = [...css.matchAll(/var\((--[\w-]+)/g)]
      .map((match) => match[1] ?? '')
      .filter((name) => PALETTE.test(name) && !tokens.has(name));
    expect([...new Set(unnamed)]).toEqual([]);
  });

  it('finds a color written by hand and lets a token through', () => {
    expect(
      [
        'color: #ffb340',
        'background: rgb(255 255 255 / 0.1)',
        'box-shadow: 0 1px 2px oklch(0% 0 0)',
        'border-color: white',
        'background: Canvas',
      ].map(writesColor),
    ).toEqual([true, true, true, true, true]);
    expect(
      [
        'color: var(--orange-625)',
        'background: color-mix(in srgb, var(--white) 10%, transparent)',
        'border: 1px solid currentColor',
        'transition: background-color 0.2s var(--ease-out)',
        'content: "red"',
      ].map(writesColor),
    ).toEqual([false, false, false, false, false]);
  });
});
