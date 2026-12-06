import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { PastAction } from '../wrapper/events.ts';
import { actionStack, freshIds, stillOpen } from './action-stack.ts';
import { ActionCard } from './ActionCard.tsx';
import { chime } from './chime.ts';
import { Edge } from './Edge.tsx';
import { useMessages } from './i18n/index.ts';
import { PastActions } from './PastActions.tsx';
import { useConversation } from './use-conversation.ts';
import { focusEdge, releaseEdge } from './wrapper.ts';

const SETTLE_MS = 150;
const LIST_WIDTH = 400;
const PAST_EVENTS = new Set(['action-closed', 'cleared']);
const PAST_REFRESH_MS = 120;

export function Actions() {
  const t = useMessages();
  const [past, setPast] = useState<PastAction[]>([]);
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readPast = useCallback((it: { pastActions(): Promise<PastAction[]> }) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const request = ++asked.current;
      void it
        .pastActions()
        .then((actions) => {
          if (request === asked.current) setPast(actions);
        })
        .catch(() => undefined);
    }, PAST_REFRESH_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const { client, state } = useConversation({
    onEvent(event, it) {
      if (PAST_EVENTS.has(event.type)) readPast(it);
    },
  });
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const keys = useRef(false);

  useEffect(() => {
    if (client) readPast(client);
  }, [client, readPast]);

  const takeKeys = () => {
    if (keys.current) return;
    keys.current = true;
    void focusEdge().catch(() => undefined);
  };
  const giveKeysBack = () => {
    if (!keys.current) return;
    keys.current = false;
    void releaseEdge().catch(() => undefined);
  };

  useEffect(() => {
    document.title = t.actionsLabel;
  }, [t]);

  const openKey = state.actions.map((action) => action.actionId).join(' ');
  const openIds = useMemo(() => (openKey ? openKey.split(' ') : []), [openKey]);
  useEffect(() => {
    setShownIds((shown) => {
      const kept = stillOpen(shown, openIds);
      return kept.size === shown.size ? shown : kept;
    });
    if (openIds.length === 0) return;
    const timer = setTimeout(() => {
      setShownIds((shown) => {
        const fresh = freshIds(shown, openIds);
        return fresh.length === 0 ? shown : new Set([...shown, ...fresh]);
      });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [openIds]);

  const heard = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (freshIds(heard.current, [...shownIds]).length > 0) {
      chime();
      setOpen(true);
    }
    heard.current = shownIds;
  }, [shownIds]);

  const stack = actionStack(state.actions, shownIds);
  const waiting = stack.length > 0;
  const shown = waiting || past.length > 0;

  const waited = useRef(false);
  useEffect(() => {
    const answered = waited.current && !waiting;
    waited.current = waiting;
    if (waiting || (!answered && shown)) return;
    setOpen(false);
    giveKeysBack();
  }, [waiting, shown]);

  const close = (giveBack: boolean) => {
    setOpen(false);
    if (giveBack) giveKeysBack();
    else keys.current = false;
  };

  return (
    <Edge
      side="right"
      label={t.actionsLabel}
      openLabel={t.actionsOpen}
      closeLabel={t.actionsClose}
      dots={stack.map((action) => action.actionId)}
      listWidth={LIST_WIDTH}
      shown={shown}
      open={open}
      onOpen={() => {
        setOpen(true);
        takeKeys();
      }}
      onClose={close}
    >
      <div className="actions-card">
        {client
          ? stack.map((action) => (
              <ActionCard
                key={action.actionId}
                action={action}
                work={action.workId ? state.works.get(action.workId)?.title : undefined}
                onAnswer={(choice, values) => client.answer(action.actionId, choice, values)}
                onTyping={takeKeys}
              />
            ))
          : null}
        <PastActions actions={past} />
      </div>
    </Edge>
  );
}
