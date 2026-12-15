import { describe, expect, it } from 'vitest';

import { nameOf, type PageView, readTree, roleOf } from '../../extension/tree.ts';

interface Fake {
  tag: string;
  attrs: Record<string, string>;
  kids: (Fake | string)[];
  value?: string;
  checked?: boolean;
  selected?: boolean;
  disabled?: boolean;
  shown?: boolean;
  labels?: Fake[];
  parent?: Fake;
}

function el(tag: string, attrs: Record<string, string> = {}, ...kids: (Fake | string)[]): Fake {
  const node: Fake = { tag, attrs, kids };
  for (const kid of kids) if (typeof kid !== 'string') kid.parent = node;
  return node;
}

function rootOf(node: Fake): Fake {
  return node.parent ? rootOf(node.parent) : node;
}

function all(node: Fake): Fake[] {
  return [node, ...node.kids.flatMap((kid) => (typeof kid === 'string' ? [] : all(kid)))];
}

const view: PageView<Fake> = {
  tag: (node) => node.tag,
  attr: (node, name) => node.attrs[name] ?? null,
  contents: (node) => node.kids,
  byId: (node, id) => all(rootOf(node)).find((each) => each.attrs.id === id) ?? null,
  labels: (node) =>
    node.labels ??
    all(rootOf(node)).filter((each) => each.tag === 'label' && node.attrs.id && each.attrs.for === node.attrs.id),
  visible: (node) => node.shown !== false,
  value: (node) => node.value ?? null,
  checked: (node) => node.checked ?? null,
  selected: (node) => node.selected ?? false,
  disabled: (node) => node.disabled ?? false,
};

function input(attrs: Record<string, string>, more: Partial<Fake> = {}): Fake {
  return Object.assign(el('input', attrs), more);
}

describe('reading a page as a tree', () => {
  it('names what can be pressed from ARIA, labels, alt text and content', () => {
    const page = el(
      'body',
      {},
      el('span', { id: 'mail-label' }, 'Your mail'),
      input({ id: 'mail', 'aria-labelledby': 'mail-label' }, { value: 'a@example.com' }),
      el('label', { for: 'name' }, 'Name'),
      input({ id: 'name' }, { value: 'Yu' }),
      el('button', { 'aria-label': 'Close' }, '×'),
      el('a', { href: '/home' }, el('img', { alt: 'Home' })),
      el('a', {}, 'not a link'),
      input({ type: 'submit', value: 'Send' }),
      input({ type: 'search', placeholder: 'Search' }),
    );
    const read = readTree(view, page, { all: false });
    expect(read.snapshot.split('\n')).toEqual([
      '- textbox "Your mail" [ref=e1] value="a@example.com"',
      '- textbox "Name" [ref=e2] value="Yu"',
      '- button "Close" [ref=e3]',
      '- link "Home" [ref=e4]',
      '- button "Send" [ref=e5]',
      '- searchbox "Search" [ref=e6]',
    ]);
    expect([...read.refs.keys()]).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
    expect(read.refs.get('e3')?.tag).toBe('button');
  });

  it('never gives the value of a password field', () => {
    const page = el(
      'form',
      {},
      el('label', { for: 'pw' }, 'Password'),
      input({ id: 'pw', type: 'password' }, { value: 'hunter2' }),
    );
    for (const every of [false, true]) {
      const { snapshot } = readTree(view, page, { all: every });
      expect(snapshot).not.toContain('hunter2');
      expect(snapshot).toContain('textbox "Password" [ref=e1] [password]');
    }
  });

  it('shows states: checked, disabled, expanded, selected, required and the heading level', () => {
    const page = el(
      'main',
      {},
      el('h2', {}, 'Settings'),
      input({ type: 'checkbox', 'aria-label': 'Remember me' }, { checked: true }),
      Object.assign(el('button', { 'aria-expanded': 'false' }, 'More'), { disabled: true }),
      input({ 'aria-label': 'City', required: '' }),
      el('div', { role: 'switch', 'aria-checked': 'true', 'aria-label': 'Dark' }),
      el('select', { 'aria-label': 'Size' }, Object.assign(el('option', {}, 'L'), { selected: true })),
    );
    const read = readTree(view, page, { all: true });
    expect(read.snapshot.split('\n')).toEqual([
      '- main',
      '  - heading "Settings" [level=2]',
      '  - checkbox "Remember me" [ref=e1] [checked]',
      '  - button "More" [ref=e2] [collapsed] [disabled]',
      '  - textbox "City" [ref=e3] [required]',
      '  - switch "Dark" [ref=e4] [checked]',
      '  - combobox "Size" [ref=e5]',
    ]);
  });

  it('leaves out what is hidden, and in compact mode keeps text but drops bare wrappers', () => {
    const page = el(
      'body',
      {},
      el('div', {}, el('div', {}, el('p', {}, 'Hello there'))),
      el('div', { hidden: '' }, el('button', {}, 'Hidden')),
      el('div', { 'aria-hidden': 'true' }, el('button', {}, 'Also hidden')),
      Object.assign(el('button', {}, 'Invisible'), { shown: false }),
      input({ type: 'hidden', value: 'token' }),
      el('script', {}, 'secret()'),
      el('nav', {}, el('a', { href: '/' }, 'Top')),
    );
    const read = readTree(view, page, { all: true });
    expect(read.snapshot.split('\n')).toEqual([
      '- paragraph',
      '  - text: Hello there',
      '- navigation',
      '  - link "Top" [ref=e1]',
    ]);
    expect(readTree(view, page, { all: false }).snapshot).toBe('- link "Top" [ref=e1]');
  });

  it('keeps text in order, and finds links inside headings and cells without repeating their text', () => {
    const page = el(
      'article',
      {},
      el('p', {}, 'Hello ', el('b', {}, 'big'), ' world'),
      el('h1', {}, el('a', { href: '/post' }, 'The post')),
      el('table', {}, el('tr', {}, el('td', {}, 'Row one ', el('button', {}, 'Edit')))),
    );
    expect(readTree(view, page, { all: true }).snapshot.split('\n')).toEqual([
      '- article',
      '  - paragraph',
      '    - text: Hello big world',
      '  - heading "The post" [level=1]',
      '    - link "The post" [ref=e1]',
      '  - table',
      '    - row',
      '      - cell "Row one Edit"',
      '        - button "Edit" [ref=e2]',
    ]);
  });

  it('gives fresh refs on each read and stops at its limits', () => {
    const page = el('body', {}, ...Array.from({ length: 5 }, (_, i) => el('button', {}, `B${i}`)));
    expect(readTree(view, page, { all: false }).refs.size).toBe(5);
    const cut = readTree(view, page, { all: false, maxRefs: 2 });
    expect(cut.cut).toBe(true);
    expect([...cut.refs.keys()]).toEqual(['e1', 'e2']);
    expect(cut.snapshot).toContain('cut');
  });

  it("puts the snapshot's mark in each ref, so a ref from another read never matches", () => {
    const page = el('body', {}, el('button', {}, 'A'));
    const first = readTree(view, page, { all: false, prefix: '0a1b2c3d:' });
    const second = readTree(view, page, { all: false, prefix: '4e5f6a7b:' });
    expect(first.snapshot).toBe('- button "A" [ref=0a1b2c3d:e1]');
    expect([...second.refs.keys()]).toEqual(['4e5f6a7b:e1']);
    expect(second.refs.get('0a1b2c3d:e1')).toBeUndefined();
  });

  it('cuts a page nested too deep instead of running out of stack', () => {
    let deep = el('button', {}, 'Bottom');
    for (let i = 0; i < 20_000; i++) deep = el('div', {}, deep);
    const read = readTree(view, el('body', {}, el('a', { href: '/' }, 'Top'), deep), { all: false });
    expect(read.cut).toBe(true);
    expect(read.snapshot.split('\n')).toEqual([
      '- link "Top" [ref=e1]',
      '- … (cut: parts of the page are nested too deep to read)',
    ]);
  });

  it('keeps joined text within the budget', () => {
    const page = el('body', {}, el('p', {}, 'a', 'b'.repeat(2_000)));
    const read = readTree(view, page, { all: true, maxChars: 300 });
    expect(read.cut).toBe(true);
    expect(read.snapshot.length).toBeLessThan(400);
    expect(readTree(view, el('p', {}, 'a', 'b'), { all: true }).snapshot).toBe('- paragraph\n  - text: a b');
  });

  it('takes the role from ARIA first, and ignores presentational images', () => {
    expect(roleOf(view, el('div', { role: 'tab button' }))).toBe('tab');
    expect(roleOf(view, el('button', { role: 'presentation' }))).toBeNull();
    expect(roleOf(view, el('img', { alt: '' }))).toBeNull();
    expect(roleOf(view, el('div', { contenteditable: 'true' }))).toBe('textbox');
    expect(nameOf(view, el('div', { title: 'Hint' }), null)).toBe('Hint');
    expect(roleOf(view, el('input', { type: 'constructor' }))).toBe('textbox');
    expect(roleOf(view, el('toString'))).toBeNull();
  });
});
