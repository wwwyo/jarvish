import { SPACE_NAME } from '../src/ui/space-name.ts';

export interface SpaceRow {
  space: string;
  title: string;
  open: boolean;
}

export const LIST_WIDTH = 300;

export function spaceRows(listed: unknown): SpaceRow[] {
  const spaces = (listed as { spaces?: unknown } | null)?.spaces;
  if (!Array.isArray(spaces)) return [];
  return spaces.flatMap((it): SpaceRow[] => {
    const { space, title, open } = (it ?? {}) as Record<string, unknown>;
    if (typeof space !== 'string' || !SPACE_NAME.test(space)) return [];
    return [
      {
        space,
        title: typeof title === 'string' && title.trim() ? title.trim() : space,
        open: open === true,
      },
    ];
  });
}

export function matches(title: string, query: string): boolean {
  return title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

export function matching(rows: readonly SpaceRow[], query: string): SpaceRow[] {
  return rows.filter((row) => matches(row.title, query));
}

export const LISTED_CHANGES: ReadonlySet<string> = new Set([
  'visual',
  'visual-closed',
  'space-closed',
  'space-deleted',
  'moved',
]);
