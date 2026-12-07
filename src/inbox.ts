export const INBOX_KINDS = ['missed', 'board', 'report', 'task'] as const;

export type InboxKind = (typeof INBOX_KINDS)[number];

export const INBOX_ID = /^i-[0-9a-f]{8}$/;

export const LATER_MINUTES = 180;

export interface InboxItem {
  id: string;
  kind: InboxKind;
  title: string;
  body: string;
  at: string;
  laterUntil: string | null;
  folded: number;
  key: string | null;
}

export function isLater(item: Pick<InboxItem, 'laterUntil'>, now: number): boolean {
  return item.laterUntil !== null && Date.parse(item.laterUntil) > now;
}

export function nextBack(items: readonly Pick<InboxItem, 'laterUntil'>[], now: number): number | null {
  const later = items.flatMap((item) => (isLater(item, now) ? [Date.parse(item.laterUntil as string)] : []));
  return later.length === 0 ? null : Math.min(...later);
}

export function inboxOrder<T extends InboxItem>(items: readonly T[], now: number): T[] {
  return items.toSorted(
    (a, b) =>
      Number(isLater(a, now)) - Number(isLater(b, now)) ||
      INBOX_KINDS.indexOf(a.kind) - INBOX_KINDS.indexOf(b.kind) ||
      Date.parse(b.at) - Date.parse(a.at),
  );
}
