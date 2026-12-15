import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { FolderOpen, Puzzle } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { type ChromeView, type Connection, SetupClient } from './wrapper.ts';

const POLL_MS = 3_000;

export function ChromeExtension({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [view, setView] = useState<ChromeView | null>(null);
  const [notOpened, setNotOpened] = useState(false);

  useEffect(() => {
    const client = new SetupClient(connection);
    let stopped = false;
    const read = () =>
      void client.chrome().then(
        (found) => {
          if (!stopped) setView(found);
        },
        () => undefined,
      );
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [connection, shown]);

  if (!view) return null;
  const state =
    view.extension === 'connected'
      ? t.chromeConnected
      : view.extension === 'outdated'
        ? t.chromeOutdated
        : t.chromeNotConnected;

  return (
    <Field className="form-field chrome-extension">
      <FieldLabel>
        <Puzzle size={14} aria-hidden />
        {t.chromeTitle}
      </FieldLabel>
      <p className="settings-sub" role="status" data-state={view.extension}>
        {state}
      </p>
      {view.extension === 'connected' ? null : (
        <>
          <FieldDescription>{t.chromeSteps}</FieldDescription>
          <code>{view.folder}</code>
          <div className="debug-actions">
            <Button
              type="button"
              onClick={async () => setNotOpened(!(await new SetupClient(connection).revealChrome().catch(() => false)))}
            >
              <FolderOpen size={14} aria-hidden />
              {t.chromeOpenFolder}
            </Button>
          </div>
          {notOpened ? <p className="settings-note-failed">{t.chromeNotOpened}</p> : null}
        </>
      )}
    </Field>
  );
}
