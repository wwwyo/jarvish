import { SPACE_NAME } from '../src/ui/space-name.ts';

export interface SpaceRow {
  space: string;
  title: string;
  kind: 'ui' | 'visual';
  open: boolean;
}

export const LIST_WIDTH = 300;

export function spaceRows(listed: unknown): SpaceRow[] {
  const spaces = (listed as { spaces?: unknown } | null)?.spaces;
  if (!Array.isArray(spaces)) return [];
  return spaces.flatMap((it): SpaceRow[] => {
    const { space, title, kind, open } = (it ?? {}) as Record<string, unknown>;
    if (typeof space !== 'string' || !SPACE_NAME.test(space)) return [];
    return [
      {
        space,
        title: typeof title === 'string' && title.trim() ? title.trim() : space,
        kind: kind === 'visual' ? 'visual' : 'ui',
        open: open === true,
      },
    ];
  });
}

export function matching(rows: readonly SpaceRow[], query: string): SpaceRow[] {
  const words = query.trim().toLocaleLowerCase();
  if (!words) return [...rows];
  return rows.filter((row) => row.title.toLocaleLowerCase().includes(words));
}

export const LISTED_CHANGES: ReadonlySet<string> = new Set([
  'ui',
  'visual',
  'visual-closed',
  'space-closed',
  'space-deleted',
  'moved',
]);
