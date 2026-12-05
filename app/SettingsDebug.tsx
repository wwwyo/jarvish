// The settings window's debug section: debug mode, for working on Jarvis from Jarvis (wrapper/debug.ts). Off by
// default. While it is on, Jarvis has tools to run the jarvish checkout's checks, read its own logs, and rebuild and
// restart itself (asked on the card every time); each conversation takes the change from its next message. While it
// is on, the section also holds the transcription test (SettingsEval.tsx). Its first row is the commit this Jarvis
// was built from, so the owner can tell whether a change that was merged is in the app that runs.
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { FolderGit2, GitCommitHorizontal, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { KeptText } from './SettingsAssistant.tsx';
import { EvalSection } from './SettingsEval.tsx';
import { type Connection, type DebugView, readDebug, saveDebug } from './wrapper.ts';

export function DebugSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [view, setView] = useState<DebugView | 'failed' | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    readDebug(connection).then((read) => setView(read ?? 'failed'));
  }, [connection, shown]);

  if (view === null) return null;
  if (view === 'failed') return <p className="error">{t.debugUnreadable}</p>;

  const change = async (next: { on: boolean } | { repo: string }) => {
    const kept = await saveDebug(connection, next);
    if (kept === null) setRefused(t.setupNotKept);
    else if ('error' in kept) setRefused(t.debugRepoProblem(kept.error));
    else {
      setRefused(null);
      setView(kept);
    }
  };
  const problem = view.repoProblem && view.repoProblem !== 'none' ? t.debugRepoProblem(view.repoProblem) : null;

  return (
    <>
      <Field className="form-field form-toggle debug-build">
        <FieldLabel>
          <GitCommitHorizontal size={14} aria-hidden />
          {t.debugBuild}
        </FieldLabel>
        <code>{view.build ?? t.debugBuildNone}</code>
      </Field>
      <Field className="form-field form-toggle">
        <Switch checked={view.on} onCheckedChange={(on) => void change({ on })}>
          <SwitchThumb />
        </Switch>
        <FieldLabel>
          <Wrench size={14} aria-hidden />
          {t.debugMode}
        </FieldLabel>
      </Field>
      <KeptText
        label={
          <>
            <FolderGit2 size={14} aria-hidden />
            {t.debugRepo}
          </>
        }
        description={
          refused || problem ? <span className="settings-note-failed">{refused ?? problem}</span> : undefined
        }
        value={view.repo ?? ''}
        max={1000}
        onKeep={(repo) => void change({ repo })}
      />
      {view.on ? <EvalSection connection={connection} shown={shown} /> : null}
    </>
  );
}
