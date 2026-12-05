// The settings window's debug section: debug mode, for working on Jarvis from Jarvis (wrapper/debug.ts). Off by
// default. While it is on, Jarvis has tools to run the jarvish checkout's checks, read its own logs, and rebuild and
// restart itself (asked on the card every time); each conversation takes the change from its next message. While it
// is on, the section also has two buttons: Restart, the same rebuild and restart (pull main, build, quit, open the
// new one), the owner's own press being the yes; and the transcription test, which opens in its own window
// (EvalWindow.tsx). Its first row is the commit this Jarvis was built from, so the owner can tell whether a change
// that was merged is in the app that runs.
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { AudioLines, FolderGit2, GitCommitHorizontal, RotateCw, Wrench } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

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

/** Where the window keeps when its own restart was asked: Jarvis quits on the way, and the Jarvis that opens next
 * (the new one, or the previous one put back) reads how that restart ended. */
const ASKED_KEY = 'jarvis.restart-asked';

function keepAsked(at: string | null): void {
  try {
    if (at === null) localStorage.removeItem(ASKED_KEY);
    else localStorage.setItem(ASKED_KEY, at);
  } catch {
    // Kept for this window only.
  }
}

function keptAsked(): string | null {
  try {
    return localStorage.getItem(ASKED_KEY);
  } catch {
    return null;
  }
}

/** How the restart asked at `asked` ended, once it is no longer running: null when the new Jarvis came up, the
 * script's status when it ended otherwise, and 'no-end' when it ended without saying how (`last` is older). */
export function restartEnd(last: RestartEnd | null, asked: string): string | null {
  if (!last || Date.parse(last.at) < Date.parse(asked)) return 'no-end';
  return DONE.has(last.status) ? null : last.status;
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
      {view.on ? <DebugActions connection={connection} shown={shown} /> : null}
    </>
  );
}

function DebugActions({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [running, setRunning] = useState(false);
  // When this window's restart was asked, so only its own end is shown.
  const asked = useRef<string | null>(keptAsked());
  // Answers to reads begun before a press are dropped: they predate the restart.
  const reads = useRef(0);
  const [problem, setProblem] = useState<string | null>(null);

  const read = useCallback(async () => {
    const begun = reads.current;
    const now = await readRestart(connection);
    if (!now || begun !== reads.current) return;
    setRunning(now.running);
    if (now.running || asked.current === null) return;
    const ended = restartEnd(now.last, asked.current);
    asked.current = null;
    keepAsked(null);
    if (ended) setProblem(restartProblem(t, ended));
  }, [connection, t]);

  // A restart asked for from Jarvis, or before the window was last shown, shows as under way too.
  useEffect(() => {
    void read();
  }, [read, shown]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [read, running]);

  const restart = async () => {
    setProblem(null);
    reads.current += 1;
    const started = await startRestart(connection);
    if (started === null) setProblem(t.debugRestartProblem('error'));
    else if ('error' in started) setProblem(restartProblem(t, started.error));
    else {
      asked.current = started.at;
      keepAsked(started.at);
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
