// The settings window's debug section: debug mode, for working on Jarvis from Jarvis (wrapper/debug.ts). Off by
// default. While it is on, Jarvis has tools to run the jarvish checkout's checks, read its own logs, and rebuild and
// restart itself (asked on the card every time); each conversation takes the change from its next message. While it
// is on, the section also has two buttons: Restart, the same rebuild and restart (pull main, build, quit, open the
// new one), the owner's own press being the yes; and the transcription test, which opens in its own window
// (EvalWindow.tsx).
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { AudioLines, FolderGit2, RotateCw, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import { KeptText } from './SettingsAssistant.tsx';
import { WaveLoading } from './WaveLoading.tsx';
import {
  type Connection,
  type DebugView,
  openEval,
  readDebug,
  readRestart,
  type RestartEnd,
  saveDebug,
  startRestart,
} from './wrapper.ts';

/** How often the button asks how the restart is going while it runs. */
const POLL_MS = 2_000;
/** desktop:restart's statuses that mean the new Jarvis is up (scripts/desktop-restart.ts). */
const DONE = new Set(['restarted', 'up-to-date', 'built']);

/** What went wrong with a restart, as the section says it: a refusal from the wrapper or how the script ended. */
export function restartProblem(t: Messages, code: string): string {
  return code === 'none' || code === 'not-absolute' || code === 'not-jarvish'
    ? t.debugRepoProblem(code)
    : t.debugRestartProblem(code);
}

/** The last restart's end, when it ended after `asked` and not with the new Jarvis up; else null. */
export function failedSince(last: RestartEnd | null, asked: string): string | null {
  if (!last || DONE.has(last.status)) return null;
  return Date.parse(last.at) >= Date.parse(asked) ? last.status : null;
}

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
      {view.on ? <DebugActions connection={connection} shown={shown} /> : null}
    </>
  );
}

function DebugActions({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [running, setRunning] = useState(false);
  // When this window asked for the restart, so only its own end is shown.
  const [asked, setAsked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // A restart asked for from Jarvis, or before the window was last shown, shows as under way too.
  useEffect(() => {
    void readRestart(connection).then((now) => setRunning(now?.running === true));
  }, [connection, shown]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void readRestart(connection).then((now) => {
        if (!now || now.running) return;
        setRunning(false);
        const failed = asked ? failedSince(now.last, asked) : null;
        if (failed) setProblem(restartProblem(t, failed));
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [connection, running, asked, t]);

  const restart = async () => {
    setProblem(null);
    const started = await startRestart(connection);
    if (started === null) setProblem(t.debugRestartProblem('error'));
    else if ('error' in started) setProblem(restartProblem(t, started.error));
    else {
      setAsked(started.at);
      setRunning(true);
    }
  };

  return (
    <>
      <div className="debug-actions">
        <Button type="button" onClick={() => void restart()} disabled={running} aria-busy={running}>
          {running ? <WaveLoading label={t.debugRestarting} small /> : <RotateCw size={14} aria-hidden />}
          {running ? t.debugRestarting : t.debugRestart}
        </Button>
        <Button type="button" onClick={() => void openEval(t.evalTitle).catch(() => undefined)}>
          <AudioLines size={14} aria-hidden />
          {t.evalTitle}
        </Button>
      </div>
      {problem ? (
        <p className="settings-note-failed" role="status">
          {problem}
        </p>
      ) : null}
    </>
  );
}
