import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { BESIDE_CARD_ID } from './action-stack.ts';
import { useMessages, type Word } from './i18n/index.ts';

export type RowsLook = 'boxed' | 'plain';

export type RowsTone = 'asking';

export interface RowEnd {
  text: string;
  at?: string;
  quiet?: boolean;
}

export function Rows({
  name,
  look,
  tone,
  children,
}: {
  name: Word;
  look: RowsLook;
  tone?: RowsTone;
  children: ReactNode;
}) {
  const t = useMessages();
  return (
    <ul className="rows" data-look={look} data-tone={tone} aria-label={t[name]}>
      {children}
    </ul>
  );
}

export function Row({
  icon: Icon,
  iconName,
  title,
  meta,
  end,
  quiet,
  shown,
  onPick,
}: {
  icon: LucideIcon;
  iconName?: Word;
  title: string;
  meta?: string;
  end?: RowEnd;
  quiet?: boolean;
  shown: boolean;
  onPick: () => void;
}) {
  const t = useMessages();
  return (
    <li className="row" data-shown={shown ? '' : undefined} data-quiet={quiet ? '' : undefined}>
      <button
        type="button"
        className="row-pick"
        aria-expanded={shown}
        aria-controls={shown ? BESIDE_CARD_ID : undefined}
        onClick={onPick}
      >
        {iconName ? (
          <span className="row-icon" role="img" aria-label={t[iconName]}>
            <Icon size={14} aria-hidden />
          </span>
        ) : (
          <span className="row-icon" aria-hidden>
            <Icon size={14} />
          </span>
        )}
        <span className="row-text">
          <span className="row-title">{title}</span>
          {meta === undefined ? null : <span className="row-meta">{meta}</span>}
        </span>
        {end === undefined ? null : end.at === undefined ? (
          <span className="row-end" data-quiet={end.quiet ? '' : undefined}>
            {end.text}
          </span>
        ) : (
          <time className="row-end" dateTime={end.at} data-quiet={end.quiet ? '' : undefined}>
            {end.text}
          </time>
        )}
      </button>
    </li>
  );
}
