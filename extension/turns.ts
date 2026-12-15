export type InTurn = <T>(key: number, work: (expired: AbortSignal) => Promise<T>) => Promise<T>;

export function takingTurns(turnMs: number): InTurn {
  const turns = new Map<number, Promise<void>>();
  return (key, work) => {
    const before = turns.get(key) ?? Promise.resolve();
    const timer = new AbortController();
    const done = before.then(() => work(timer.signal));
    const turn = before.then(() =>
      Promise.race([done, new Promise((resolve) => setTimeout(resolve, turnMs))]).then(
        () => timer.abort(),
        () => timer.abort(),
      ),
    );
    turns.set(key, turn);
    void turn.then(() => {
      if (turns.get(key) === turn) turns.delete(key);
    });
    return done;
  };
}
