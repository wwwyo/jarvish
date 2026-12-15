export interface HitView<N> {
  parent: (node: N) => N | null;
  control: (node: N) => boolean;
}

export function hitsTarget<N>(view: HitView<N>, hit: N | null, target: N, labels: readonly N[]): boolean {
  const between: N[] = [];
  for (let at = hit; at; at = view.parent(at)) {
    if (at === target) return true;
    if (labels.includes(at)) return !between.some((node) => view.control(node));
    between.push(at);
  }
  return false;
}
