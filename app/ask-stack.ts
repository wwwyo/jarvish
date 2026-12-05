// The questions the window for what Jarvis asks shows at once (AskWindow.tsx): every one still open, stacked like
// macOS's banners with the newest on top, so a second question never hides the first. Words answer the top one,
// the question the voice read out last (Conversations#newestAsk in the wrapper).

import type { OpenAsk } from './conversation.ts';

/**
 * The open questions to draw, newest first: only those open long enough to be shown (`shown`), so the questions
 * answered long ago that open and close while the conversation is replayed are never drawn.
 */
export function askStack(asks: readonly OpenAsk[], shown: ReadonlySet<string>): OpenAsk[] {
  return asks.filter((ask) => shown.has(ask.askId)).reverse();
}

/** The ids `shown` keeps: those of questions still open, so a closed one never comes back. */
export function stillOpen(shown: ReadonlySet<string>, asks: readonly OpenAsk[]): Set<string> {
  const open = new Set(asks.map((ask) => ask.askId));
  return new Set([...shown].filter((id) => open.has(id)));
}
