// What the panel shows, folded from the wrapper's events. Pure, so a replay from the start and a live stream
// end in the same state.
import type { UiBlock } from '../src/ui/blocks.ts';
import type { AskRequest, NoticeKind } from '../wrapper/events.ts';
import type { StoredEvent } from './wrapper.ts';

export type Part =
  | { type: 'text'; text: string }
  | { type: 'ui'; blocks: UiBlock[] }
  | { type: 'visual'; visualId: string; title: string; html: string };

export type Item =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; turnId: string | null; parts: Part[]; failed: boolean }
  | { kind: 'notice'; id: string; notice: NoticeKind; message: string; url?: string };

export interface OpenAsk extends AskRequest {
  askId: string;
  /** Set when the last words did not pick an option. */
  retry?: { heard: string; message: string };
}

export interface ConversationState {
  items: Item[];
  /** Open questions, oldest first. The newest is the one words answer. */
  asks: OpenAsk[];
  /** The turn in progress, if any. */
  turnId: string | null;
  /** Tools running in the turn in progress. */
  tools: string[];
  lastSeq: number;
}

export const EMPTY: ConversationState = { items: [], asks: [], turnId: null, tools: [], lastSeq: 0 };

export function fold(state: ConversationState, event: StoredEvent): ConversationState {
  if (event.seq <= state.lastSeq) return state;
  const next = { ...state, lastSeq: event.seq };
  switch (event.type) {
    case 'turn-start':
      return {
        ...next,
        items: [...state.items, { kind: 'user', id: `u-${event.turnId}`, text: event.text }],
        turnId: event.turnId,
        tools: [],
      };
    case 'text-delta':
      return { ...next, items: addPart(state.items, event.turnId, { type: 'text', text: event.text }) };
    case 'ui':
      return { ...next, items: addPart(state.items, event.turnId, { type: 'ui', blocks: event.blocks }, event.seq) };
    case 'visual': {
      const part: Part = { type: 'visual', visualId: event.visualId, title: event.title, html: event.html };
      // A redrawn visual stays where it was shown first. Visuals stored before they had ids are each new.
      const redrawn = event.visualId ? mapVisual(state.items, event.visualId, () => part) : null;
      return { ...next, items: redrawn ?? addPart(state.items, event.turnId, part, event.seq) };
    }
    case 'visual-closed':
      return { ...next, items: mapVisual(state.items, event.visualId, () => null) ?? state.items };
    case 'tool': {
      if (event.turnId !== state.turnId) return next;
      const tools = [...state.tools];
      if (event.phase === 'start') tools.push(event.name);
      else {
        const index = tools.lastIndexOf(event.name);
        if (index !== -1) tools.splice(index, 1);
      }
      return { ...next, tools };
    }
    case 'ask':
      return {
        ...next,
        asks: [
          ...state.asks,
          {
            askId: event.askId,
            kind: event.kind,
            question: event.question,
            options: event.options,
            ...(event.detail ? { detail: event.detail } : {}),
          },
        ],
      };
    case 'ask-retry':
      return {
        ...next,
        asks: state.asks.map((ask) =>
          ask.askId === event.askId ? { ...ask, retry: { heard: event.heard, message: event.message } } : ask,
        ),
      };
    case 'ask-closed':
      return { ...next, asks: state.asks.filter((ask) => ask.askId !== event.askId) };
    case 'notice':
      return {
        ...next,
        items: [
          ...state.items,
          {
            kind: 'notice',
            id: `n-${event.seq}`,
            notice: event.kind,
            message: event.message,
            ...(event.url ? { url: event.url } : {}),
          },
        ],
      };
    case 'turn-end': {
      const items =
        event.reason === 'failed'
          ? state.items.map((item) =>
              item.kind === 'assistant' && item.turnId === event.turnId ? { ...item, failed: true } : item,
            )
          : state.items;
      if (event.turnId !== state.turnId) return { ...next, items };
      return { ...next, items, turnId: null, tools: [] };
    }
    default:
      return next;
  }
}

/** Adds to the turn's answer, or starts one. A part with no turn gets an answer of its own. */
function addPart(items: Item[], turnId: string | null, part: Part, seq?: number): Item[] {
  const last = items.at(-1);
  if (turnId !== null && last?.kind === 'assistant' && last.turnId === turnId) {
    return [...items.slice(0, -1), { ...last, parts: withPart(last.parts, part) }];
  }
  if (turnId !== null) {
    const index = items.findLastIndex((item) => item.kind === 'assistant' && item.turnId === turnId);
    const found = items[index];
    if (found?.kind === 'assistant') {
      return items.map((item, i) => (i === index ? { ...found, parts: withPart(found.parts, part) } : item));
    }
  }
  const id = turnId === null ? `a-free-${seq ?? items.length}` : `a-${turnId}`;
  return [...items, { kind: 'assistant', id, turnId, parts: [part], failed: false }];
}

/** The items with the visual's part replaced (or removed, for null), or null when no part shows it. */
function mapVisual(items: Item[], visualId: string, change: (part: Part) => Part | null): Item[] | null {
  let found = false;
  const next = items.map((item) => {
    if (item.kind !== 'assistant' || !item.parts.some((p) => p.type === 'visual' && p.visualId === visualId)) {
      return item;
    }
    found = true;
    const parts = item.parts.flatMap((p) => {
      if (p.type !== 'visual' || p.visualId !== visualId) return [p];
      const changed = change(p);
      return changed ? [changed] : [];
    });
    return { ...item, parts };
  });
  return found ? next : null;
}

/** Text that streams in joins the text before it. */
function withPart(parts: Part[], part: Part): Part[] {
  const last = parts.at(-1);
  if (part.type === 'text' && last?.type === 'text')
    return [...parts.slice(0, -1), { type: 'text', text: last.text + part.text }];
  return [...parts, part];
}
