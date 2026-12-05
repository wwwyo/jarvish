import type { OpenAsk } from './conversation.ts';

export function askStack(asks: readonly OpenAsk[], shown: ReadonlySet<string>): OpenAsk[] {
  return asks.filter((ask) => shown.has(ask.askId)).reverse();
}

export function stillOpen(shown: ReadonlySet<string>, openIds: readonly string[]): Set<string> {
  const open = new Set(openIds);
  return new Set([...shown].filter((id) => open.has(id)));
}
