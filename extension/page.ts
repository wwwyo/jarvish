import type { Direction } from '../src/chrome.ts';
import { hitsTarget, type HitView } from './hit.ts';
import type { PageAnswer, PageApi, PageFailure, PageGlobal } from './page-api.ts';
import { type PageView, readTree, squash } from './tree.ts';

const STALE: PageFailure = {
  ok: false,
  code: 'STALE_REF',
  message: 'That ref is gone: the page changed since it was read. Read it again.',
};

const dom: PageView<Element> = {
  tag: (node) => node.tagName.toLowerCase(),
  attr: (node, name) => node.getAttribute(name),
  contents: (node) => {
    const slotted = node instanceof HTMLSlotElement ? node.assignedNodes({ flatten: true }) : [];
    const nodes = slotted.length > 0 ? slotted : [...(node.shadowRoot ?? node).childNodes];
    return nodes.flatMap((child): (Element | string)[] =>
      child.nodeType === Node.TEXT_NODE ? [child.textContent ?? ''] : child instanceof Element ? [child] : [],
    );
  },
  byId: (node, id) => {
    const root = node.getRootNode();
    return root instanceof Document || root instanceof ShadowRoot ? root.getElementById(id) : null;
  },
  labels: (node) =>
    node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement
      ? [...(node.labels ?? [])]
      : [],
  visible: (node) => {
    if (node instanceof HTMLSlotElement || getComputedStyle(node).display === 'contents') return true;
    return node.checkVisibility({ visibilityProperty: true });
  },
  value: (node) =>
    node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement
      ? node.value
      : null,
  checked: (node) =>
    node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio') ? node.checked : null,
  selected: (node) => node instanceof HTMLOptionElement && node.selected,
  disabled: (node) => node.matches(':disabled'),
};

const COVERED: PageFailure = {
  ok: false,
  code: 'BAD_STEP',
  message: 'Something else covers that element on the page (a dialog or a banner, perhaps). Read the page again.',
};

const UNFOCUSED: PageFailure = {
  ok: false,
  code: 'BAD_STEP',
  message: 'That element does not take the keyboard (it may be disabled). Read the page again.',
};

function snapshotId(): string {
  return [...crypto.getRandomValues(new Uint8Array(4))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function within(inner: Node | null, outer: Node): boolean {
  for (let at = inner; at; at = at.parentNode ?? (at instanceof ShadowRoot ? at.host : null)) {
    if (at === outer) return true;
  }
  return false;
}

const CONTROL =
  'a[href], button, input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="tab"], [role="option"]';

const hits: HitView<Element> = {
  parent: (node) => {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  },
  control: (node) => node.matches(CONTROL),
};

function hitAt(x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

function focused(): Element | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

function createPage(): PageApi {
  let refs = new Map<string, Element>();

  const find = (ref: string): Element | null => {
    const node = refs.get(ref.replace(/^@/, ''));
    return node?.isConnected ? node : null;
  };

  return {
    read(all) {
      const read = readTree(dom, document.body ?? document.documentElement, { all, prefix: `${snapshotId()}:` });
      refs = read.refs;
      return { url: location.href, title: document.title, snapshot: read.snapshot, cut: read.cut };
    },
    point(ref) {
      const node = find(ref);
      if (!node) return STALE;
      node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box = node.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) {
        return {
          ok: false,
          code: 'BAD_STEP',
          message: 'That element has no size on the page, so it cannot be pressed.',
        };
      }
      const labels = dom.labels(node);
      for (const rect of [box, ...node.getClientRects()]) {
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        if (hitsTarget(hits, hitAt(x, y), node, labels)) return { ok: true, x, y };
      }
      return COVERED;
    },
    focus(ref, selectAll) {
      const node = find(ref);
      if (!node) return STALE;
      if (!(node instanceof HTMLElement))
        return { ok: false, code: 'BAD_STEP', message: 'That element takes no text.' };
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
      node.focus();
      if (!within(focused(), node)) return UNFOCUSED;
      if (selectAll) {
        if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.select();
        else if (node.isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      }
      return { ok: true };
    },
    choose(ref, option): PageAnswer<{ chosen: string }> {
      const node = find(ref);
      if (!node) return STALE;
      if (!(node instanceof HTMLSelectElement)) {
        return { ok: false, code: 'BAD_STEP', message: 'select works only on a list of options (a <select>).' };
      }
      const options = [...node.options];
      const wanted = squash(option);
      const found =
        options.find((each) => each.value === option) ?? options.find((each) => squash(each.label) === wanted);
      if (!found) {
        const listed = options.map((each) => squash(each.label)).join(', ');
        return { ok: false, code: 'BAD_STEP', message: `No option "${option}". The options: ${listed}` };
      }
      node.selectedIndex = found.index;
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, chosen: squash(found.label) };
    },
    checked(ref) {
      const node = find(ref);
      if (!node) return STALE;
      const role = node.getAttribute('role');
      const radio =
        role === 'radio' || role === 'menuitemradio' || (node instanceof HTMLInputElement && node.type === 'radio');
      const aria = node.getAttribute('aria-checked');
      if (aria !== null) return { ok: true, checked: aria === 'true', radio };
      return { ok: true, checked: dom.checked(node), radio };
    },
    scroll(ref, direction: Direction) {
      const target = ref === null ? null : find(ref);
      if (ref !== null && !target) return STALE;
      const step = 0.8;
      const across = direction === 'left' || direction === 'right';
      const sign = direction === 'up' || direction === 'left' ? -1 : 1;
      const box = target ?? document.scrollingElement ?? document.documentElement;
      const size = across ? box.clientWidth || innerWidth : box.clientHeight || innerHeight;
      const by = sign * Math.round(size * step);
      box.scrollBy({ left: across ? by : 0, top: across ? 0 : by, behavior: 'instant' });
      return { ok: true };
    },
  };
}

const page = globalThis as PageGlobal;
page.jarvisPage ??= createPage();
