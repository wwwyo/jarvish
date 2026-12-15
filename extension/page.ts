import type { Direction } from '../src/chrome.ts';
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

function createPage(): PageApi {
  let refs = new Map<string, Element>();

  const find = (ref: string): Element | null => {
    const node = refs.get(ref.replace(/^@/, ''));
    return node?.isConnected ? node : null;
  };

  return {
    read(all) {
      const read = readTree(dom, document.body ?? document.documentElement, { all });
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
      return { ok: true, x: box.left + box.width / 2, y: box.top + box.height / 2 };
    },
    focus(ref, selectAll) {
      const node = find(ref);
      if (!node) return STALE;
      if (!(node instanceof HTMLElement))
        return { ok: false, code: 'BAD_STEP', message: 'That element takes no text.' };
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
      node.focus();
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
      const wanted = squash(option);
      const found = [...node.options].find((each) => each.value === option || squash(each.label) === wanted);
      if (!found) {
        const listed = [...node.options].map((each) => squash(each.label)).join(', ');
        return { ok: false, code: 'BAD_STEP', message: `No option "${option}". The options: ${listed}` };
      }
      node.value = found.value;
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, chosen: squash(found.label) };
    },
    checked(ref) {
      const node = find(ref);
      if (!node) return STALE;
      const aria = node.getAttribute('aria-checked');
      if (aria !== null) return { ok: true, checked: aria === 'true' };
      return { ok: true, checked: dom.checked(node) };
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
