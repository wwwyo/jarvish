import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { crossing, HOVER, lineage, movesUnderPointer } from '../../app/hover.ts';

const APP = new URL('../../app/', import.meta.url);

interface Node {
  name: string;
  parentElement: Node | null;
}

const node = (name: string, parentElement: Node | null): Node => ({ name, parentElement });

describe('what the pointer is over', () => {
  const html = node('html', null);
  const reply = node('reply', html);
  const dismiss = node('dismiss', reply);
  const notice = node('notice', html);

  it('is the element under it and every element around it', () => {
    expect(lineage(dismiss).map((it) => it.name)).toEqual(['dismiss', 'reply', 'html']);
    expect(lineage(null)).toEqual([]);
  });

  it('changes only for the elements the pointer left or entered', () => {
    const { left, entered } = crossing(lineage(dismiss), lineage(notice));
    expect(left.map((it) => it.name)).toEqual(['dismiss', 'reply']);
    expect(entered.map((it) => it.name)).toEqual(['notice']);
  });

  it('leaves everything when the pointer leaves the window', () => {
    const { left, entered } = crossing(lineage(dismiss), lineage<Node>(null));
    expect(left).toHaveLength(3);
    expect(entered).toEqual([]);
  });
});

describe('a pointer that stays still', () => {
  it('looks again when the page changes under it', () => {
    expect(movesUnderPointer([{ type: 'childList', attributeName: null }])).toBe(true);
    expect(movesUnderPointer([{ type: 'attributes', attributeName: 'data-behind' }])).toBe(true);
    expect(movesUnderPointer([{ type: 'attributes', attributeName: 'style' }])).toBe(true);
  });

  it('does not look again for its own marks', () => {
    expect(movesUnderPointer([{ type: 'attributes', attributeName: HOVER }])).toBe(false);
  });
});

describe('hover in a window that is not in front', () => {
  it('answers every :hover in the styles to the mark the pointer feed sets too', () => {
    const css = readFileSync(new URL('styles.css', APP), 'utf8');
    const lone = css.split('\n').filter((line) => /:hover(?!, \[data-hover\])/.test(line));
    expect(lone).toEqual([]);
  });

  it('follows the pointer on every page', () => {
    const pages = readdirSync(APP).filter((name) => name === 'main.tsx' || name.endsWith('-main.tsx'));
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(readFileSync(new URL(page, APP), 'utf8')).toContain('followPointer();');
  });

  it.each(['main', 'actions', 'spaces'])(
    'takes the first click in the %s window, which sits over other apps',
    (label) => {
      const config = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')) as {
        app: { windows: { label: string; acceptFirstMouse?: boolean }[] };
      };
      expect(config.app.windows.find((it) => it.label === label)?.acceptFirstMouse).toBe(true);
    },
  );
});
