import { Button } from '@ui-sdk/react/button';
import { AppWindow, X } from 'lucide-react';

import { textPieces } from '../src/links.ts';
import type { Reply } from './conversation.ts';
import type { Messages } from './i18n/index.ts';
import { LinkedText } from './LinkedText.tsx';
import { SnippetCard } from './SnippetCard.tsx';

export interface ReplySpace {
  space: string;
  title: string;
}

export function replySpaces(reply: Reply): ReplySpace[] {
  const seen = new Map<string, ReplySpace>();
  for (const part of reply.parts)
    if (part.type === 'visual') seen.set(part.space, { space: part.space, title: part.title });
  return [...seen.values()];
}

export function ReplyParts({ reply, t }: { reply: Reply; t: Messages }) {
  return reply.parts.map((part, index) => {
    const key = `${reply.id}-${index}`;
    if (part.type === 'snippet') return <SnippetCard key={key} text={part.text} t={t} />;
    if (part.type !== 'text' || !part.text.trim()) return null;
    return (
      <p key={key}>
        <LinkedText pieces={textPieces(part.text.trim())} />
      </p>
    );
  });
}

export function ReplyCard({
  reply,
  answering,
  t,
  onOpenSpace,
  onDismiss,
}: {
  reply: Reply;
  answering: boolean;
  t: Messages;
  onOpenSpace: (space: ReplySpace) => void;
  onDismiss: () => void;
}) {
  const spaces = replySpaces(reply);
  return (
    <section className="reply" aria-label={t.replyLabel} aria-live="polite" aria-busy={answering}>
      <div className="reply-body">
        <ReplyParts reply={reply} t={t} />
      </div>
      {spaces.length > 0 ? (
        <div className="reply-spaces">
          {spaces.map((space) => (
            <Button
              key={space.space}
              type="button"
              className="reply-space"
              onClick={(event) => {
                event.stopPropagation();
                onOpenSpace(space);
              }}
            >
              <AppWindow size={12} aria-hidden />
              {space.title || space.space}
            </Button>
          ))}
        </div>
      ) : null}
      <Button
        type="button"
        className="icon-button reply-dismiss"
        aria-label={t.noticeDismiss}
        title={t.noticeDismiss}
        onClick={(event) => {
          event.stopPropagation();
          onDismiss();
        }}
      >
        <X size={14} aria-hidden />
      </Button>
    </section>
  );
}
