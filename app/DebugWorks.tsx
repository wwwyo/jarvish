import { useEffect, useState } from 'react';

import { pastTime } from './action-stack.ts';
import { type Messages, useMessages } from './i18n/index.ts';
import { type Connection, type DebugWork, readWorks } from './wrapper.ts';

const POLL_MS = 2_000;

export function workMeta(work: DebugWork, t: Messages, now: Date): string {
  const started = work.startedAt ? pastTime(work.startedAt, now) : '';
  return [work.id, t.debugWorkKind(work.kind), t.debugWorkSteps(work.steps, work.total), started]
    .filter(Boolean)
    .join(' · ');
}

export function DebugWorks({ connection }: { connection: Connection }) {
  const t = useMessages();
  const [works, setWorks] = useState<DebugWork[] | 'failed' | null>(null);

  useEffect(() => {
    let live = true;
    const read = async () => {
      const got = await readWorks(connection);
      if (live) setWorks(got ?? 'failed');
    };
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [connection]);

  if (works === null) return null;
  if (works === 'failed') return <p className="settings-note settings-note-failed">{t.debugWorksUnreadable}</p>;
  if (works.length === 0) return <p className="settings-note">{t.debugWorksNone}</p>;
  const now = new Date();
  return (
    <ul className="debug-works" aria-label={t.debugWorks}>
      {works.map((work) => (
        <li key={work.id} className="debug-work" data-state={work.state}>
          <div className="debug-work-head">
            <span className="debug-work-title">{work.title}</span>
            <span className="debug-work-state">{t.debugWorkState(work.state)}</span>
          </div>
          <p className="debug-work-meta">{workMeta(work, t, now)}</p>
          <dl className="debug-work-parts">
            <dt>{t.debugWorkAsked}</dt>
            <dd>{work.task}</dd>
            {work.recentSteps.length > 0 ? (
              <>
                <dt>{t.debugWorkRecent}</dt>
                <dd>
                  <ol className="debug-work-steps">
                    {work.recentSteps.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                </dd>
              </>
            ) : null}
            {work.report ? (
              <>
                <dt>{t.debugWorkReport}</dt>
                <dd>{work.report}</dd>
              </>
            ) : null}
          </dl>
        </li>
      ))}
    </ul>
  );
}
