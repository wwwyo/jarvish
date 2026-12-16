export type TurnFrom = { work: string };

type StoredTurnFrom = Partial<TurnFrom> & { board?: string; frame?: string };

export function saidByUser(event: StoredTurnFrom): boolean {
  return event.work === undefined && event.frame === undefined && event.board === undefined;
}
