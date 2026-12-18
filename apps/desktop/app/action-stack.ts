import type { PastAction } from '@navie/server/events.ts';
import { DENY } from '@navie/shared/action.ts';
import { type EdgeCard, type EdgeCardKind, sameCard } from '@navie/shared/edge-card.ts';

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

export const BESIDE_CARD_ID = 'beside-card';

export type CardsHere = Record<EdgeCardKind, readonly string[]>;

export function besideCard(picked: EdgeCard | null, here: CardsHere): EdgeCard | null {
  return picked && here[picked.kind].includes(picked.id) ? picked : null;
}

export function pickCard(picked: EdgeCard | null, card: EdgeCard): EdgeCard | null {
  return sameCard(picked, card) ? null : card;
}

export function afterAnswered(picked: EdgeCard | null, waiting: readonly string[]): EdgeCard | null {
  if (picked?.kind !== 'action' || waiting.includes(picked.id)) return picked;
  const next = waiting[0];
  return next === undefined ? null : { kind: 'action', id: next };
}

export interface AnswerWords {
  allowOption: string;
  alwaysOption: string;
  denyOption: string;
  actionTimedOut: string;
  actionCancelled: string;
}

export function pastAnswer(action: PastAction, words: AnswerWords): string {
  if (action.choice === null) return action.by === 'timeout' ? words.actionTimedOut : words.actionCancelled;
  if (action.kind === 'permission') {
    if (action.choice === 'allow') return words.allowOption;
    if (action.choice === 'always') return words.alwaysOption;
    if (action.choice === DENY) return words.denyOption;
  }
  return action.options.find((option) => option.id === action.choice)?.label ?? action.choice;
}

export function pastTime(at: string, now: Date): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return '';
  const clock = `${when.getHours()}:${String(when.getMinutes()).padStart(2, '0')}`;
  if (when.toDateString() === now.toDateString()) return clock;
  const day = `${when.getMonth() + 1}/${when.getDate()}`;
  return when.getFullYear() === now.getFullYear() ? `${day} ${clock}` : `${when.getFullYear()}/${day} ${clock}`;
}
