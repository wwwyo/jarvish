// Words of Jarvis's answer with its links (src/links.ts): a link shows its words and opens its address in the owner's
// browser when pressed, never in the panel.
import { Fragment } from 'react';

import type { TextPiece } from '../src/links.ts';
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
