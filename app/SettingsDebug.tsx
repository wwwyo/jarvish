import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { AudioLines, FolderGit2, GitCommitHorizontal, ListChecks, RotateCw, Wrench } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { DebugWorks } from './DebugWorks.tsx';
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
  saveSetting,
  startRestart,
} from './wrapper.ts';

const POLL_MS = 2_000;
const DONE = new Set(['restarted', 'up-to-date', 'built']);

export function restartProblem(t: Messages, code: string): string {
  return code === 'none' || code === 'not-absolute' || code === 'not-jarvish'
    ? t.debugRepoProblem(code)
    : t.debugRestartProblem(code);
}

const ASKED_KEY = 'jarvis.restart-asked';

function keepAsked(at: string | null): void {
  try {
    if (at === null) localStorage.removeItem(ASKED_KEY);
    else localStorage.setItem(ASKED_KEY, at);
  } catch {}
}

function keptAsked(): string | null {
  try {
    return localStorage.getItem(ASKED_KEY);
  } catch {
    return null;
  }
}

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
    const saved = await saveSetting(connection, 'debug', next);
    const kept = saved && 'value' in saved ? await readDebug(connection) : null;
    if (saved && 'error' in saved) setRefused(t.debugRepoProblem(saved.error));
    else if (kept === null) setRefused(t.setupNotKept);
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
  const asked = useRef<string | null>(keptAsked());
  const reads = useRef(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [worksOpen, setWorksOpen] = useState(false);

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
        <Button type="button" aria-expanded={worksOpen} onClick={() => setWorksOpen(!worksOpen)}>
          <ListChecks size={14} aria-hidden />
          {t.debugWorks}
        </Button>
      </div>
      {worksOpen ? <DebugWorks connection={connection} /> : null}
      {problem ? (
        <p className="settings-note-failed" role="status">
          {problem}
        </p>
      ) : null}
    </>
  );
}
