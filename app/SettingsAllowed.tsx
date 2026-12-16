import { PanelsTopLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { RemovableChip } from './PhraseTable.tsx';
import { type Connection, SetupClient, type SetupView } from './wrapper.ts';

type Sent = Promise<SetupView | { error: string } | { status: number }>;

export function AllowedSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [setup, setSetup] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState(false);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const changes = useRef(0);
  const client = new SetupClient(connection);

  useEffect(() => {
    const before = changes.current;
    new SetupClient(connection).read().then(
      (found) => {
        if (changes.current !== before) return;
        setSetup(found);
        setFailed(found === null);
      },
      () => {
        if (changes.current === before) setFailed(true);
      },
    );
  }, [connection, shown]);

  const change = useCallback(
    async (send: () => Sent) => {
      setNote(null);
      setChanging(true);
      try {
        const answer = await send().catch(() => ({ status: 0 }));
        if ('auth' in answer) {
          changes.current += 1;
          setSetup(answer);
          return true;
        }
        setNote(t.setupNotKept);
        return false;
      } finally {
        setChanging(false);
      }
    },
    [t],
  );

  if (failed) return <p className="settings-empty">{t.setupUnreadable}</p>;
  if (!setup) return <p className="settings-empty">{t.settingsConnecting}</p>;

  return (
    <>
      <div className="settings-group">
        <h3 className="with-icon">
          <PanelsTopLeft size={15} aria-hidden />
          {t.frameReadsTitle}
        </h3>
        <div className="chip-cell">
          {setup.frameReads.map((read) => (
            <RemovableChip
              key={JSON.stringify(read)}
              text={t.frameRead(read.title, read.host)}
              removeLabel={t.allowedRemove(t.frameRead(read.title, read.host))}
              disabled={changing}
              onRemove={() => void change(() => client.removeFrameRead(read))}
            />
          ))}
        </div>
        {setup.frameReads.length === 0 ? <p className="settings-sub">{t.allowedNone}</p> : null}
      </div>
      {note ? (
        <p className="settings-note settings-note-failed" role="status">
          {note}
        </p>
      ) : null}
    </>
  );
}
