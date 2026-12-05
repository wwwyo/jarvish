// What the panel shows, folded from the wrapper's events. Pure, so a replay from the start and a live stream
// end in the same state.
import type { UiBlock } from '../src/ui/blocks.ts';
import type { AskRequest, ContextUse, ModelInfo, NoticeKind } from '../wrapper/events.ts';
import type { StoredEvent } from './wrapper.ts';

/** UI pieces and visuals show in the window named `window`, one window per subject (src/ui/blocks.ts). */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'ui'; blocks: UiBlock[]; window: string }
  | { type: 'visual'; visualId: string; title: string; html: string; window: string };

export type Item =
  /** `reaction` is the emoji Jarvis answered these words with instead of words (conversation_react). */
  | { kind: 'user'; id: string; text: string; reaction?: string }
  | { kind: 'assistant'; id: string; turnId: string | null; parts: Part[]; failed: boolean }
  | { kind: 'notice'; id: string; notice: NoticeKind; message: string; url?: string };

export interface OpenAsk extends AskRequest {
  askId: string;
  /** Set when the last words did not pick an option. */
  retry?: { heard: string; message: string };
}

/** A step running in the turn, with what it does in a few words. */
export interface Step {
  name: string;
  label: string;
}

export interface ConversationState {
  items: Item[];
  /** Open questions, oldest first. The newest is the one words answer. */
  asks: OpenAsk[];
  /** The turn in progress, if any. */
  turnId: string | null;
  /** When the turn in progress started (ms since the epoch), for the time it has taken so far. */
  turnStartedAt: number | null;
  /** Steps running in the turn in progress, oldest first. */
  tools: Step[];
  /** The step the turn finished last, shown while Jarvis thinks on. */
  lastStep: string | null;
  /** How many steps the turn has taken so far. */
  steps: number;
  /** What the turn in progress did last: a step started or ended, or words of the answer came in. */
  lastActivity: 'step' | 'text' | null;
  /** The model the conversation thinks with, as the harness last said. */
  model: ModelInfo | null;
  /** How full the model's context is, as of its last answer. */
  context: ContextUse | null;
  /**
   * Where the conversation the panel shows starts in `items`: after the last time it was cleared. What came before
   * stays in `items` only for the windows, whose pieces and visuals stay open.
   */
  start: number;
  lastSeq: number;
}

export const EMPTY: ConversationState = {
  items: [],
  asks: [],
  turnId: null,
  turnStartedAt: null,
  tools: [],
  lastStep: null,
  steps: 0,
  lastActivity: null,
  model: null,
  context: null,
  start: 0,
  lastSeq: 0,
};

const IDLE: Pick<ConversationState, 'turnId' | 'turnStartedAt' | 'tools' | 'lastStep' | 'steps' | 'lastActivity'> = {
  turnId: null,
  turnStartedAt: null,
  tools: [],
  lastStep: null,
  steps: 0,
  lastActivity: null,
};

export function fold(state: ConversationState, event: StoredEvent): ConversationState {
  if (event.seq <= state.lastSeq) return state;
  const next = { ...state, lastSeq: event.seq };
  switch (event.type) {
    case 'turn-start':
      return {
        ...next,
        items: [...state.items, { kind: 'user', id: `u-${event.turnId}`, text: event.text }],
        ...IDLE,
        turnId: event.turnId,
        turnStartedAt: startedAt(event.at),
      };
    case 'turn-add':
      // Said while the turn worked: they show as the owner's, and the rest of the turn's answer comes under them.
      return {
        ...next,
        items: [...state.items, { kind: 'user', id: `u-add-${event.seq}`, text: event.text }],
      };
    case 'text-delta':
      return {
        ...next,
        items: addPart(state.items, event.turnId, { type: 'text', text: event.text }),
        lastActivity: event.turnId !== null && event.turnId === state.turnId ? 'text' : state.lastActivity,
      };
    case 'ui': {
      const part: Part = { type: 'ui', blocks: event.blocks, window: windowOf(event) };
      return { ...next, items: addPart(state.items, event.turnId, part, event.seq) };
    }
    case 'visual': {
      const window = windowOf(event);
      const part: Part = { type: 'visual', visualId: event.visualId, title: event.title, html: event.html, window };
      // A redrawn visual stays where it was shown first, in its window. Visuals stored before they had ids are each new.
      const redrawn = event.visualId
        ? mapVisual(state.items, event.visualId, (old) => ({ ...part, window: old.window }))
        : null;
      return { ...next, items: redrawn ?? addPart(state.items, event.turnId, part, event.seq) };
    }
    case 'visual-closed':
      return { ...next, items: mapVisual(state.items, event.visualId, () => null) ?? state.items };
    case 'window-closed':
      return { ...next, items: withoutWindow(state.items, event.window) };
    case 'moved':
      return { ...next, items: moveParts(state.items, event.from, event.to, event.piece) };
    case 'tool': {
      if (event.turnId !== state.turnId) return next;
      if (event.phase === 'start') {
        const step = { name: event.name, label: event.label || event.name };
        return { ...next, tools: [...state.tools, step], steps: state.steps + 1, lastActivity: 'step' };
      }
      const index = state.tools.findLastIndex((step) => step.name === event.name);
      if (index === -1) return next;
      const ended = state.tools[index] as Step;
      return {
        ...next,
        tools: state.tools.filter((_, i) => i !== index),
        lastStep: ended.label,
        lastActivity: 'step',
      };
    }
    case 'status':
      return {
        ...next,
        model: event.model ?? state.model,
        context: event.context ?? state.context,
      };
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
            ...(event.fields?.length ? { fields: event.fields } : {}),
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
    case 'ask-closed': {
      const asks = state.asks.filter((ask) => ask.askId !== event.askId);
      // Words that answered no question went on to the turn that asked: they show as the owner's, and the rest of
      // that turn's answer comes under them.
      if (event.by !== 'words' || !event.heard) return { ...next, asks };
      return {
        ...next,
        asks,
        items: [...state.items, { kind: 'user', id: `u-ask-${event.askId}`, text: event.heard }],
      };
    }
    case 'notice':
      // The same notice twice in one exchange (stored before the wrapper kept them apart) shows once.
      if (repeatedNotice(state.items, state.start, event)) return next;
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
    case 'reaction': {
      // The owner's newest words in the turn: its own, or words that went on to it past a question (u-ask-…).
      const start = state.items.findIndex((item) => item.kind === 'user' && item.id === `u-${event.turnId}`);
      if (start < 0) return next;
      let at = start;
      for (let index = state.items.length - 1; index > start; index--) {
        if (state.items[index]?.kind === 'user') {
          at = index;
          break;
        }
      }
      return {
        ...next,
        items: state.items.map((item, index) =>
          index === at && item.kind === 'user' ? { ...item, reaction: event.emoji } : item,
        ),
      };
    }
    case 'cleared':
      return { ...next, ...IDLE, asks: [], context: null, start: state.items.length };
    case 'turn-end': {
      const items =
        event.reason === 'failed'
          ? state.items.map((item) =>
              item.kind === 'assistant' && item.turnId === event.turnId ? { ...item, failed: true } : item,
            )
          : state.items;
      if (event.turnId !== state.turnId) return { ...next, items };
      return { ...next, items, ...IDLE };
    }
    default:
      return next;
  }
}

function repeatedNotice(items: Item[], from: number, event: Extract<StoredEvent, { type: 'notice' }>): boolean {
  // Since the owner last spoke, within the conversation shown (a clear starts it afresh).
  const start = Math.max(from, items.findLastIndex((item) => item.kind === 'user') + 1);
  return items
    .slice(start)
    .some(
      (item) =>
        item.kind === 'notice' &&
        item.notice === event.kind &&
        item.message === event.message &&
        item.url === event.url,
    );
}

/**
 * The window a UI piece or a visual shows in. Those stored before windows had names each have one of their own:
 * a visual its id's, a piece its place in the conversation's.
 */
export function windowOf(event: Extract<StoredEvent, { type: 'ui' | 'visual' }>): string {
  if (event.window) return event.window;
  return event.type === 'visual' && event.visualId ? event.visualId : `p-${event.seq}`;
}

/** How the assistant (the round shape at the top of the panel) looks: what Jarvis is doing, at a glance. */
export type OrbState = 'offline' | 'idle' | 'thinking' | 'working' | 'answering' | 'waiting';

export function orbState(state: ConversationState, connected: boolean): OrbState {
  if (!connected) return 'offline';
  if (state.asks.length > 0) return 'waiting';
  if (state.turnId === null) return 'idle';
  if (state.tools.length > 0) return 'working';
  return state.lastActivity === 'text' ? 'answering' : 'thinking';
}

/**
 * The last exchange, which is all the panel shows of the conversation: the owner's last words and what came
 * after them (the answer, notices). Before the owner has said anything, the notices so far.
 */
export function lastExchange(state: ConversationState): Item[] {
  const items = state.items.slice(state.start);
  const start = items.findLastIndex((item) => item.kind === 'user');
  if (start !== -1) return items.slice(start);
  return items.filter((item) => item.kind === 'notice');
}

/** How many exchanges the panel keeps above the last one, for the owner to scroll back to (App.tsx). */
export const EARLIER_EXCHANGES = 50;

/**
 * What the panel shows of the conversation: the last exchange (lastExchange), and above it up to `earlier` of the
 * exchanges before, so the conversation reads on as the newest words come in and the owner can scroll back. `from`
 * is where the last exchange starts in `items`: what comes before it is earlier.
 */
export function recentExchanges(
  state: ConversationState,
  earlier: number = EARLIER_EXCHANGES,
): { items: Item[]; from: number } {
  const items = state.items.slice(state.start);
  const owners = items.flatMap((item, index) => (item.kind === 'user' ? [index] : []));
  const last = owners.at(-1);
  if (last === undefined) return { items: lastExchange(state), from: 0 };
  const first = owners[Math.max(0, owners.length - 1 - Math.max(0, earlier))] ?? last;
  return { items: items.slice(first), from: last - first };
}

/** A UI piece or a visual, which show in their subject's own window, in the order they came. */
export interface Shown {
  key: string;
  part: Exclude<Part, { type: 'text' }>;
}

/** What shows in one subject's window, in the order it came. */
export function windowParts(state: ConversationState, window: string): Shown[] {
  return shownParts(state).filter(({ part }) => part.window === window);
}

/** A window's title: its newest visual's, or null when it holds only UI pieces (or nothing). */
export function windowTitle(shown: Shown[]): string | null {
  const last = shown.findLast(({ part }) => part.type === 'visual')?.part;
  return last?.type === 'visual' ? last.title : null;
}

export function shownParts(state: ConversationState): Shown[] {
  return state.items.flatMap((item) =>
    item.kind === 'assistant'
      ? item.parts.flatMap((part, index): Shown[] =>
          part.type === 'text'
            ? []
            : [{ key: part.type === 'visual' && part.visualId ? `v-${part.visualId}` : `${item.id}-${index}`, part }],
        )
      : [],
  );
}

function startedAt(at: string | undefined): number {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(time) ? time : Date.now();
}

/**
 * Adds to the turn's answer, or starts one. A part with no turn gets an answer of its own, and so does a part that
 * comes after the owner spoke in the middle of the turn (words that answered no question).
 */
function addPart(items: Item[], turnId: string | null, part: Part, seq?: number): Item[] {
  const last = items.at(-1);
  if (turnId !== null && last?.kind === 'assistant' && last.turnId === turnId) {
    return [...items.slice(0, -1), { ...last, parts: withPart(last.parts, part) }];
  }
  if (turnId !== null) {
    const index = items.findLastIndex((item) => item.kind === 'assistant' && item.turnId === turnId);
    const found = items[index];
    const spokeSince = items.slice(index + 1).some((item) => item.kind === 'user');
    if (found?.kind === 'assistant' && !spokeSince) {
      return items.map((item, i) => (i === index ? { ...found, parts: withPart(found.parts, part) } : item));
    }
    if (found)
      return [...items, { kind: 'assistant', id: `a-${turnId}-${items.length}`, turnId, parts: [part], failed: false }];
  }
  const id = turnId === null ? `a-free-${seq ?? items.length}` : `a-${turnId}`;
  return [...items, { kind: 'assistant', id, turnId, parts: [part], failed: false }];
}

/** The items without what showed in the window. */
function withoutWindow(items: Item[], window: string): Item[] {
  return items.map((item) =>
    item.kind === 'assistant' && item.parts.some((part) => part.type !== 'text' && part.window === window)
      ? { ...item, parts: item.parts.filter((part) => part.type === 'text' || part.window !== window) }
      : item,
  );
}

/**
 * The items with the window's piece at `piece` (its place among the window's pieces, in the order shown), or all
 * of them, shown in the window `to`. Each stays where it stands in the conversation, so in the order shown.
 */
function moveParts(items: Item[], from: string, to: string, piece?: number): Item[] {
  let at = -1;
  return items.map((item) => {
    if (item.kind !== 'assistant') return item;
    let changed = false;
    const parts = item.parts.map((part) => {
      if (part.type === 'text' || part.window !== from) return part;
      at += 1;
      if (piece !== undefined && at !== piece) return part;
      changed = true;
      return { ...part, window: to };
    });
    return changed ? { ...item, parts } : item;
  });
}

type VisualPart = Extract<Part, { type: 'visual' }>;

/** The items with the visual's part replaced (or removed, for null), or null when no part shows it. */
function mapVisual(items: Item[], visualId: string, change: (part: VisualPart) => Part | null): Item[] | null {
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
