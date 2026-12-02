// What the panel shows, folded from the wrapper's events. Pure, so a replay from the start and a live stream
// end in the same state.
import type { UiBlock } from '../src/ui/blocks.ts';
import type { AskRequest, ContextUse, ModelInfo, NoticeKind } from '../wrapper/events.ts';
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
   * Where a model the owner picked stands: picked (it takes over with the next message), starting (that message
   * went out, and the harness has not said which model answers yet), or null (no switch under way).
   */
  modelSwitch: 'picked' | 'starting' | null;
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
  modelSwitch: null,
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
        modelSwitch: state.modelSwitch === 'picked' ? 'starting' : state.modelSwitch,
      };
    case 'text-delta':
      return {
        ...next,
        items: addPart(state.items, event.turnId, { type: 'text', text: event.text }),
        lastActivity: event.turnId !== null && event.turnId === state.turnId ? 'text' : state.lastActivity,
      };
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
        modelSwitch: state.modelSwitch === 'starting' ? null : state.modelSwitch,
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
      return { ...next, items, ...IDLE };
    }
    default:
      return next;
  }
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
  const start = state.items.findLastIndex((item) => item.kind === 'user');
  if (start !== -1) return state.items.slice(start);
  return state.items.filter((item) => item.kind === 'notice');
}

/** A UI piece or a visual, which show in their own window, in the order they came. */
export interface Shown {
  key: string;
  part: Exclude<Part, { type: 'text' }>;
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

/** The owner picked a model (or the default) on the panel: it answers from the next message on. */
export function modelPicked(state: ConversationState): ConversationState {
  return { ...state, modelSwitch: 'picked' };
}

function startedAt(at: string | undefined): number {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(time) ? time : Date.now();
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
