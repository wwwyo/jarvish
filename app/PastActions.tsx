import { ShieldQuestion, Sparkles } from 'lucide-react';

import { DENY } from '../wrapper/answers.ts';
import type { PastAction } from '../wrapper/events.ts';
import { BESIDE_CARD_ID, pastAnswer, pastTime } from './action-stack.ts';
import { useMessages } from './i18n/index.ts';

function declined(action: PastAction): boolean {
  return action.choice === null || (action.kind === 'permission' && action.choice === DENY);
}

export function PastActions({
  actions,
  picked,
  onPick,
}: {
  actions: readonly PastAction[];
  picked: string | null;
  onPick: (actionId: string) => void;
}) {
  const t = useMessages();
  if (actions.length === 0) return null;
  return (
    <ul className="past-actions" aria-label={t.actionsPast}>
      {actions.map((action) => {
        const permission = action.kind === 'permission';
        const Kind = permission ? ShieldQuestion : Sparkles;
        const shown = picked === action.actionId;
        return (
          <li key={action.actionId} className="past-action" data-shown={shown ? '' : undefined}>
            <button
              type="button"
              className="past-action-pick"
              aria-expanded={shown}
              aria-controls={shown ? BESIDE_CARD_ID : undefined}
              onClick={() => onPick(action.actionId)}
            >
              <span
                className="past-action-kind"
                role="img"
                aria-label={permission ? t.actionPermission : t.actionQuestion}
              >
                <Kind size={14} aria-hidden />
              </span>
              <span className="past-action-question">{action.question}</span>
              <span className="past-action-answer" data-declined={declined(action) ? '' : undefined}>
                {pastAnswer(action, t)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function PastCard({ action }: { action: PastAction }) {
  const t = useMessages();
  const permission = action.kind === 'permission';
  const Kind = permission ? ShieldQuestion : Sparkles;
  return (
    <section className="action past-card" aria-label={t.actionsPast}>
      <div className="action-head">
        <span className="action-kind" role="img" aria-label={permission ? t.actionPermission : t.actionQuestion}>
          <Kind size={16} aria-hidden />
        </span>
        <p className="action-question">{action.question}</p>
      </div>
      {action.detail ? <pre className="action-detail">{action.detail}</pre> : null}
      <p className="past-card-answer">
        <span className="past-action-answer" data-declined={declined(action) ? '' : undefined}>
          {pastAnswer(action, t)}
        </span>
        <time dateTime={action.at}>{pastTime(action.at, new Date())}</time>
      </p>
    </section>
  );
}
