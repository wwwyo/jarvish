import { ShieldQuestion, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { DENY } from '../wrapper/answers.ts';
import type { PastAction } from '../wrapper/events.ts';
import { pastAnswer, pastTime } from './action-stack.ts';
import { useMessages } from './i18n/index.ts';

export function PastActions({ actions }: { actions: readonly PastAction[] }) {
  const t = useMessages();
  const [unfolded, setUnfolded] = useState<string | null>(null);
  if (actions.length === 0) return null;
  const now = new Date();
  return (
    <ul className="past-actions" aria-label={t.actionsPast}>
      {actions.map((action) => {
        const permission = action.kind === 'permission';
        const Kind = permission ? ShieldQuestion : Sparkles;
        const open = unfolded === action.actionId;
        const declined = action.choice === null || (permission && action.choice === DENY);
        return (
          <li key={action.actionId} className="past-action" data-open={open ? '' : undefined}>
            <button
              type="button"
              className="past-action-pick"
              aria-expanded={open}
              onClick={() => setUnfolded(open ? null : action.actionId)}
            >
              <span
                className="past-action-kind"
                role="img"
                aria-label={permission ? t.actionPermission : t.actionQuestion}
              >
                <Kind size={14} aria-hidden />
              </span>
              <span className="past-action-question">{action.question}</span>
              <span className="past-action-answer" data-declined={declined ? '' : undefined}>
                {pastAnswer(action, t)}
              </span>
            </button>
            {open ? (
              <div className="past-action-more">
                {action.detail ? <pre className="action-detail">{action.detail}</pre> : null}
                <time dateTime={action.at}>{pastTime(action.at, now)}</time>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
