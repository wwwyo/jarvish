import type { TextPiece } from '@navie/shared/links.ts';
import { Fragment } from 'react';

import { openWebLink } from './wrapper.ts';

export function LinkedText({ pieces }: { pieces: TextPiece[] }) {
  return (
    <>
      {pieces.map((piece) => {
        const href = piece.href;
        if (!href) return <Fragment key={piece.from}>{piece.text}</Fragment>;
        return (
          <a
            key={piece.from}
            className="said-link"
            href={href}
            title={href}
            onClick={(event) => {
              event.preventDefault();
              void openWebLink(href).catch(() => undefined);
            }}
          >
            {piece.text}
          </a>
        );
      })}
    </>
  );
}
