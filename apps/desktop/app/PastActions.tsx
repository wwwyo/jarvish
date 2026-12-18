import type { PastAction } from '@navie/server/events.ts';
import { DENY } from '@navie/shared/action.ts';
import { ShieldQuestion, Sparkles } from 'lucide-react';

import { pastAnswer, pastTime } from './action-stack.ts';
import { useMessages } from './i18n/index.ts';
import { Row, Rows } from './Row.tsx';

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
    <Rows name="actionsPast" look="plain">
      {actions.map((action) => {
        const permission = action.kind === 'permission';
        return (
          <Row
            key={action.actionId}
            icon={permission ? ShieldQuestion : Sparkles}
            iconName={permission ? 'actionPermission' : 'actionQuestion'}
            title={action.question}
            end={{ text: pastAnswer(action, t), quiet: declined(action) }}
            shown={picked === action.actionId}
            onPick={() => onPick(action.actionId)}
          />
        );
      })}
    </Rows>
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
        <span className="past-card-choice" data-quiet={declined(action) ? '' : undefined}>
          {pastAnswer(action, t)}
        </span>
        <time dateTime={action.at}>{pastTime(action.at, new Date())}</time>
      </p>
    </section>
  );
}
