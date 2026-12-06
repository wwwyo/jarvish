import type { OpenAction } from './conversation.ts';

export function actionStack(actions: readonly OpenAction[], shown: ReadonlySet<string>): OpenAction[] {
  return actions.filter((action) => shown.has(action.actionId)).reverse();
}

export function stillOpen(shown: ReadonlySet<string>, openIds: readonly string[]): Set<string> {
  const open = new Set(openIds);
  return new Set([...shown].filter((id) => open.has(id)));
}

export function freshIds(seen: ReadonlySet<string>, ids: readonly string[]): string[] {
  return ids.filter((id) => !seen.has(id));
}
