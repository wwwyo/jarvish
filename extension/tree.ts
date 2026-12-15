export interface PageView<N> {
  tag(node: N): string;
  attr(node: N, name: string): string | null;
  contents(node: N): readonly (N | string)[];
  byId(node: N, id: string): N | null;
  labels(node: N): readonly N[];
  visible(node: N): boolean;
  value(node: N): string | null;
  checked(node: N): boolean | null;
  selected(node: N): boolean;
  disabled(node: N): boolean;
}

export interface ReadOptions {
  all: boolean;
  maxRefs?: number;
  maxChars?: number;
  maxDepth?: number;
  prefix?: string;
}

export interface Read<N> {
  snapshot: string;
  refs: Map<string, N>;
  cut: boolean;
}

const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'base']);

export const INTERACTIVE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'option',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
]);

const NAMED_BY_CONTENT = new Set([
  'button',
  'link',
  'heading',
  'option',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
  'checkbox',
  'radio',
  'switch',
  'cell',
  'columnheader',
  'rowheader',
  'tooltip',
]);

const LEAVES = new Set([
  'button',
  'link',
  'option',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'checkbox',
  'radio',
  'switch',
  'textbox',
  'searchbox',
  'combobox',
  'slider',
  'spinbutton',
  'img',
]);

const TAG_ROLES: Record<string, string> = {
  button: 'button',
  summary: 'button',
  textarea: 'textbox',
  option: 'option',
  nav: 'navigation',
  main: 'main',
  header: 'banner',
  footer: 'contentinfo',
  aside: 'complementary',
  form: 'form',
  search: 'search',
  table: 'table',
  tr: 'row',
  td: 'cell',
  th: 'columnheader',
  ul: 'list',
  ol: 'list',
  li: 'listitem',
  dialog: 'dialog',
  article: 'article',
  section: 'region',
  fieldset: 'group',
  progress: 'progressbar',
  meter: 'meter',
  iframe: 'iframe',
  p: 'paragraph',
  hr: 'separator',
};

const INPUT_ROLES: Record<string, string> = {
  button: 'button',
  submit: 'button',
  reset: 'button',
  image: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  number: 'spinbutton',
  search: 'searchbox',
};

const MAX_NAME = 100;
const MAX_VALUE = 200;

export function childrenOf<N>(view: PageView<N>, node: N): N[] {
  return view.contents(node).filter((part): part is N => typeof part !== 'string');
}

function hidden<N>(view: PageView<N>, node: N): boolean {
  const tag = view.tag(node);
  return (
    SKIPPED.has(tag) ||
    view.attr(node, 'hidden') !== null ||
    view.attr(node, 'aria-hidden') === 'true' ||
    (tag === 'input' && (view.attr(node, 'type') ?? '').toLowerCase() === 'hidden') ||
    !view.visible(node)
  );
}

export function textOf<N>(view: PageView<N>, node: N, depth = 0): string {
  if (depth > 30 || hidden(view, node)) return '';
  const label = view.attr(node, 'aria-label');
  if (label && squash(label)) return label;
  const tag = view.tag(node);
  if (tag === 'img' || (tag === 'input' && (view.attr(node, 'type') ?? '').toLowerCase() === 'image')) {
    return view.attr(node, 'alt') ?? '';
  }
  return view
    .contents(node)
    .map((part) => (typeof part === 'string' ? part : textOf(view, part, depth + 1)))
    .join(' ');
}

export function roleOf<N>(view: PageView<N>, node: N): string | null {
  const explicit = view.attr(node, 'role')?.trim().split(/\s+/)[0]?.toLowerCase();
  if (explicit === 'presentation' || explicit === 'none') return null;
  if (explicit) return explicit;
  const tag = view.tag(node);
  if (tag === 'a') return view.attr(node, 'href') === null ? null : 'link';
  if (tag === 'input') {
    const type = (view.attr(node, 'type') ?? 'text').toLowerCase();
    return own(INPUT_ROLES, type) ?? 'textbox';
  }
  if (tag === 'select') return view.attr(node, 'multiple') === null ? 'combobox' : 'listbox';
  if (tag === 'img') return view.attr(node, 'alt') === '' ? null : 'img';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (view.attr(node, 'contenteditable') === 'true' || view.attr(node, 'contenteditable') === '') return 'textbox';
  return own(TAG_ROLES, tag) ?? null;
}

export function nameOf<N>(view: PageView<N>, node: N, role: string | null): string {
  const labelledBy = view.attr(node, 'aria-labelledby');
  if (labelledBy) {
    const named = labelledBy
      .split(/\s+/)
      .map((id) => view.byId(node, id))
      .filter((found): found is N => found !== null)
      .map((found) => textOf(view, found))
      .join(' ');
    if (squash(named)) return clip(named, MAX_NAME);
  }
  const label = view.attr(node, 'aria-label');
  if (label && squash(label)) return clip(label, MAX_NAME);
  const tag = view.tag(node);
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const type = (view.attr(node, 'type') ?? '').toLowerCase();
    if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
      const value = view.attr(node, 'value');
      if (value) return clip(value, MAX_NAME);
    }
    const labelled = view
      .labels(node)
      .map((each) => textOf(view, each))
      .join(' ');
    if (squash(labelled)) return clip(labelled, MAX_NAME);
  }
  const alt = view.attr(node, 'alt');
  if ((tag === 'img' || tag === 'input') && alt) return clip(alt, MAX_NAME);
  if (role && NAMED_BY_CONTENT.has(role)) {
    const text = textOf(view, node);
    if (squash(text)) return clip(text, MAX_NAME);
  }
  const hint = view.attr(node, 'placeholder') ?? view.attr(node, 'title');
  return hint ? clip(hint, MAX_NAME) : '';
}

export function isPassword<N>(view: PageView<N>, node: N): boolean {
  return view.tag(node) === 'input' && (view.attr(node, 'type') ?? '').toLowerCase() === 'password';
}

function states<N>(view: PageView<N>, node: N, role: string): string[] {
  const shown: string[] = [];
  const tag = view.tag(node);
  if (role === 'heading') {
    const level = /^h([1-6])$/.exec(tag)?.[1] ?? view.attr(node, 'aria-level');
    if (level) shown.push(`level=${level}`);
  }
  const ariaChecked = view.attr(node, 'aria-checked');
  const checked = ariaChecked === null ? view.checked(node) : ariaChecked === 'true';
  if (checked) shown.push('checked');
  if (ariaChecked === 'mixed') shown.push('mixed');
  if (view.attr(node, 'aria-pressed') === 'true') shown.push('pressed');
  const expanded = view.attr(node, 'aria-expanded');
  if (expanded === 'true') shown.push('expanded');
  if (expanded === 'false') shown.push('collapsed');
  if (view.attr(node, 'aria-selected') === 'true' || (tag === 'option' && view.selected(node))) shown.push('selected');
  if (view.disabled(node) || view.attr(node, 'aria-disabled') === 'true') shown.push('disabled');
  if (view.attr(node, 'required') !== null || view.attr(node, 'aria-required') === 'true') shown.push('required');
  if (isPassword(view, node)) shown.push('password');
  return shown;
}

function valueOf<N>(view: PageView<N>, node: N, role: string): string | null {
  if (isPassword(view, node)) return null;
  if (!['textbox', 'searchbox', 'combobox', 'slider', 'spinbutton'].includes(role)) return null;
  const tag = view.tag(node);
  const value = tag === 'input' || tag === 'textarea' || tag === 'select' ? view.value(node) : textOf(view, node);
  return value ? clip(value, MAX_VALUE) : null;
}

export function readTree<N>(view: PageView<N>, root: N, options: ReadOptions): Read<N> {
  const maxRefs = options.maxRefs ?? 2_000;
  const maxChars = options.maxChars ?? 200_000;
  const maxDepth = options.maxDepth ?? 400;
  const prefix = options.prefix ?? '';
  const refs = new Map<string, N>();
  const lines: string[] = [];
  let chars = 0;
  let cut = false;
  let tooDeep = false;
  let textAt: number | null = null;

  const write = (depth: number, line: string): boolean => {
    if (cut) return false;
    const indented = `${options.all ? '  '.repeat(depth) : ''}- ${line}`;
    if (chars + indented.length > maxChars) {
      cut = true;
      return false;
    }
    chars += indented.length + 1;
    lines.push(indented);
    textAt = null;
    return true;
  };

  const writeText = (depth: number, text: string): void => {
    const run = squash(text);
    if (!run || cut) return;
    const last = textAt === null ? undefined : lines[textAt];
    if (last !== undefined && last.startsWith(`${'  '.repeat(depth)}- text: `) && last.length < 500) {
      const added = clip(run, 500);
      if (chars + added.length + 1 > maxChars) {
        cut = true;
        return;
      }
      lines[textAt as number] = `${last} ${added}`;
      chars += added.length + 1;
      return;
    }
    if (write(depth, `text: ${clip(run, 500)}`)) textAt = lines.length - 1;
  };

  const visit = (node: N, depth: number, quiet: boolean, level: number): void => {
    if (cut || hidden(view, node)) return;
    if (level > maxDepth) {
      tooDeep = true;
      return;
    }
    const role = roleOf(view, node);
    const interactive =
      (role !== null && INTERACTIVE.has(role)) || (role === null && isFocusable(view.attr(node, 'tabindex')));
    let next = depth;
    if (interactive) {
      if (refs.size >= maxRefs) {
        cut = true;
        return;
      }
      const ref = `${prefix}e${refs.size + 1}`;
      if (write(depth, describe(view, node, role ?? 'generic', ref))) refs.set(ref, node);
      next = depth + 1;
      if (role !== null && LEAVES.has(role)) return;
    } else if (role !== null) {
      if (options.all) {
        const name = nameOf(view, node, role);
        const shown = states(view, node, role);
        write(depth, [role, ...(name ? [JSON.stringify(name)] : []), ...shown.map((state) => `[${state}]`)].join(' '));
        next = depth + 1;
      }
      if (LEAVES.has(role)) return;
    }
    const named = role !== null && NAMED_BY_CONTENT.has(role);
    for (const part of view.contents(node)) {
      if (typeof part !== 'string') visit(part, next, quiet || named, level + 1);
      else if (options.all && !quiet && !named) writeText(next, part);
    }
  };

  visit(root, 0, false, 0);
  if (cut) lines.push('- … (cut: the page is too long; read with all false for only what can be pressed)');
  else if (tooDeep) lines.push('- … (cut: parts of the page are nested too deep to read)');
  return { snapshot: lines.join('\n'), refs, cut: cut || tooDeep };
}

function describe<N>(view: PageView<N>, node: N, role: string, ref: string): string {
  const name = nameOf(view, node, role);
  const parts = [role, ...(name ? [JSON.stringify(name)] : []), `[ref=${ref}]`];
  for (const state of states(view, node, role)) parts.push(`[${state}]`);
  const value = valueOf(view, node, role);
  if (value !== null) parts.push(`value=${JSON.stringify(value)}`);
  return parts.join(' ');
}

function isFocusable(tabindex: string | null): boolean {
  if (tabindex === null) return false;
  const index = Number(tabindex);
  return Number.isInteger(index) && index >= 0;
}

export function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function clip(text: string, max: number): string {
  const line = squash(text);
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
