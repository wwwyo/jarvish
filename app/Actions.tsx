import { useEffect, useMemo, useRef, useState } from 'react';

import { actionStack, freshIds, stillOpen } from './action-stack.ts';
import { ActionCard } from './ActionCard.tsx';
import { chime } from './chime.ts';
import { Edge } from './Edge.tsx';
import { useMessages } from './i18n/index.ts';
import { useConversation } from './use-conversation.ts';
import { focusEdge, releaseEdge } from './wrapper.ts';

const SETTLE_MS = 150;
const LIST_WIDTH = 400;

export function Actions() {
  const t = useMessages();
  const { client, state } = useConversation();
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const keys = useRef(false);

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
  const shown = stack.length > 0;

  useEffect(() => {
    if (shown) return;
    setOpen(false);
    giveKeysBack();
  }, [shown]);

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
      </div>
    </Edge>
  );
}
