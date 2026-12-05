import type { OpenAsk } from './conversation.ts';

export function askStack(asks: readonly OpenAsk[], shown: ReadonlySet<string>): OpenAsk[] {
  return asks.filter((ask) => shown.has(ask.askId)).reverse();
}

export function stillOpen(shown: ReadonlySet<string>, asks: readonly OpenAsk[]): Set<string> {
  const open = new Set(asks.map((ask) => ask.askId));
  return new Set([...shown].filter((id) => open.has(id)));
}
