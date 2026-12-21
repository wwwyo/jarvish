import { textPieces } from '@navie/shared/links.ts';
import { Button } from '@ui-sdk/react/button';
import { Play, X } from 'lucide-react';
import { type MouseEvent, type UIEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Reply } from './conversation.ts';
import { Frame } from './Frame.tsx';
import type { Messages } from './i18n/index.ts';
import { LinkedText } from './LinkedText.tsx';
import { SnippetCard } from './SnippetCard.tsx';

export interface ReplyFrames {
  load(frameId: string): Promise<{ title: string; html: string } | null>;
  say(text: string): void;
}

const FOOT_SLACK = 24;
const STAY_MIN_MS = 8_000;
const STAY_MAX_MS = 45_000;
const READ_MS_PER_CHAR = 80;

export function replyStayMs(reply: Pick<Reply, 'parts'>): number {
  const read = reply.parts.reduce((chars, part) => chars + (part.type === 'frame' ? 0 : part.text.length), 0);
  return Math.min(STAY_MAX_MS, STAY_MIN_MS + read * READ_MS_PER_CHAR);
}

export function nearFoot(box: { scrollHeight: number; clientHeight: number; scrollTop: number }): boolean {
  return box.scrollHeight - box.clientHeight - box.scrollTop < FOOT_SLACK;
}

export function opensFromReply(target: { closest(selector: string): unknown } | null, selected: string): boolean {
  return selected === '' && !target?.closest('a, button');
}

function useFollowFoot(content: unknown) {
  const box = useRef<HTMLDivElement>(null);
  const atFoot = useRef(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (element && atFoot.current) element.scrollTop = element.scrollHeight;
  }, [content]);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    atFoot.current = nearFoot(event.currentTarget);
  };
  return { box, onScroll };
}

function ReplyFrame({
  frameId,
  title,
  frames,
  waits,
  t,
}: {
  frameId: string;
  title: string;
  frames: ReplyFrames;
  waits: boolean;
  t: Messages;
}) {
  const [started, setStarted] = useState(!waits);
  if (!started)
    return (
      <Button
        type="button"
        className="frame-waiting"
        aria-label={t.frameStart(title)}
        title={t.frameStart(title)}
        onClick={(event) => {
          event.stopPropagation();
          setStarted(true);
        }}
      >
        <Play size={12} aria-hidden />
        <span>{title}</span>
      </Button>
    );
  return <LoadedFrame frameId={frameId} title={title} frames={frames} />;
}

function LoadedFrame({ frameId, title, frames }: { frameId: string; title: string; frames: ReplyFrames }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    frames
      .load(frameId)
      .then((frame) => live && setHtml(frame?.html ?? null))
      .catch(() => live && setHtml(null));
    return () => {
      live = false;
    };
  }, [frameId, frames]);
  if (html === null) return null;
  return <Frame title={title} html={html} onSay={frames.say} />;
}

export function ReplyParts({
  reply,
  t,
  frames,
  framesWait = false,
}: {
  reply: Reply;
  t: Messages;
  frames: ReplyFrames | null;
  framesWait?: boolean;
}) {
  return reply.parts.map((part, index) => {
    const key = `${reply.id}-${index}`;
    if (part.type === 'snippet') return <SnippetCard key={key} text={part.text} t={t} />;
    if (part.type === 'frame')
      return frames ? (
        <ReplyFrame key={key} frameId={part.frameId} title={part.title} frames={frames} waits={framesWait} t={t} />
      ) : null;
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
  frames,
  onOpen,
  onDismiss,
}: {
  reply: Reply;
  answering: boolean;
  t: Messages;
  frames: ReplyFrames | null;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const body = useFollowFoot(reply.parts);
  const open = (event: MouseEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (opensFromReply(target, getSelection()?.toString() ?? '')) onOpen();
  };
  return (
    <section className="reply" aria-label={t.replyLabel} aria-live="polite" aria-busy={answering} onClick={open}>
      <div ref={body.box} className="reply-body" onScroll={body.onScroll}>
        <ReplyParts reply={reply} t={t} frames={frames} />
      </div>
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
        <X size={12} aria-hidden />
      </Button>
    </section>
  );
}
