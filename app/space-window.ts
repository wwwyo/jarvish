import { WINDOWS } from '../src/desktop.ts';
import { SPACE_NAME } from '../src/ui/space-name.ts';
import type { StoredEvent } from './wrapper.ts';

export const SPACE_PREFIX = WINDOWS.spacePrefix;

export function spaceOfLabel(label: string): string | null {
  if (!label.startsWith(SPACE_PREFIX)) return null;
  const space = label.slice(SPACE_PREFIX.length);
  return SPACE_NAME.test(space) ? space : null;
}

export const REOPEN_MAX = 8;

export function toReopen(listed: unknown): { space: string; title: string | null }[] {
  const spaces = (listed as { spaces?: unknown } | null)?.spaces;
  if (!Array.isArray(spaces)) return [];
  return spaces
    .flatMap((it): { space: string; title: string | null }[] => {
      const { space, title } = (it ?? {}) as { space?: unknown; title?: unknown };
      if (typeof space !== 'string' || !SPACE_NAME.test(space)) return [];
      return [{ space, title: typeof title === 'string' && title.trim() ? title : null }];
    })
    .slice(-REOPEN_MAX);
}

const OPENED_AT = Date.now();
const CLOCK_SLACK_MS = 2_000;

export function isLive(event: Pick<StoredEvent, 'at'>, openedAt = OPENED_AT): boolean {
  const at = event.at ? Date.parse(event.at) : Number.NaN;
  return Number.isFinite(at) && at >= openedAt - CLOCK_SLACK_MS;
}
