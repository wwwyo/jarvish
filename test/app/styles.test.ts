import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const STYLES = new URL('../../app/styles.css', import.meta.url);
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const PALETTE_TOKEN = /var\((--(?:black|white|gray-\d+|red-\d+|clay-\d+|orange-\d+|green-\d+|blue-\d+))\)/g;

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

describe('the app styles', () => {
  const css = readFileSync(STYLES, 'utf8');

  it('writes hex colors only in :root, so every other rule names a token', () => {
    const outside = declarations(css)
      .filter((it) => it.rule !== ':root' && HEX.test(it.text))
      .map((it) => `${it.line}: ${it.rule} { ${it.text} }`);
    expect(outside).toEqual([]);
  });

  it('uses only the color tokens that :root names', () => {
    const named = new Set(
      declarations(css)
        .filter((it) => it.rule === ':root')
        .map((it) => it.text.split(':')[0]?.trim()),
    );
    const unnamed = [...css.matchAll(PALETTE_TOKEN)].map((match) => match[1]).filter((token) => !named.has(token));
    expect([...new Set(unnamed)]).toEqual([]);
  });

  it('finds a hex color written outside :root', () => {
    const found = declarations(':root { --red: #f00; }\n.pin { color: #ffb340; }');
    expect(found.filter((it) => it.rule !== ':root' && HEX.test(it.text)).map((it) => it.rule)).toEqual(['.pin']);
  });
});
