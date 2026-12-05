import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Button } from '@ui-sdk/react/button';
import { Checkbox, CheckboxGroup, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Progress, ProgressIndicator, ProgressTrack } from '@ui-sdk/react/progress';
import { Mic, Play, SkipBack, SkipForward, Square } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { EVAL_SOURCES, type EvalSource, type ScoredResult } from '../src/transcription-eval.ts';
import type { SetSummary, SetView } from '../wrapper/transcription-eval.ts';
import { SelectField } from './form-parts.tsx';
import { type Messages, useMessages } from './i18n/index.ts';
import { forLanguage, readVoiceSettings, type VoiceModel } from './voice-choices.ts';
import { recognitionHint } from './voice-words.ts';
import { WaveLoading } from './WaveLoading.tsx';
import { connect, type Connection, makeEvalSet, readEvalSet, readEvalSets, readVocabulary } from './wrapper.ts';

interface RunProgress {
  running: boolean;
  set: string | null;
  done: number;
  total: number;
  model: string | null;
  run: string | null;
  error: string | null;
}

interface Recorded {
  set: string;
  index: number;
  error: string | null;
}

export function nextToRead(count: number, recorded: readonly number[], from: number): number | null {
  const done = new Set(recorded);
  for (let index = from; index < count; index++) if (!done.has(index)) return index;
  return null;
}

export function percent(rate: number | null): string {
  return rate === null ? '–' : `${(rate * 100).toFixed(1)}%`;
}

export function byModel(results: readonly ScoredResult[]) {
  const rows = new Map<string, { model: string; name: string; without?: ScoredResult; with?: ScoredResult }>();
  for (const result of results) {
    const row = rows.get(result.model) ?? { model: result.model, name: result.name };
    if (result.vocabulary) row.with = result;
    else row.without = result;
    rows.set(result.model, row);
  }
  return [...rows.values()];
}

function rateCell(t: Messages, result: ScoredResult | undefined): string {
  if (!result) return '–';
  return result.failed > 0 ? `${percent(result.rate)} · ${t.evalFailed(result.failed)}` : percent(result.rate);
}

function sourceName(t: Messages, source: EvalSource): string {
  return source === 'jarvis' ? t.evalFromJarvis : t.evalFromClaude;
}

const FIRST_READ_TRIES = 15;

export function EvalWindow() {
  const t = useMessages();
  const [connection, setConnection] = useState<Connection | null>(null);

  useEffect(() => {
    document.title = t.evalTitle;
    void getCurrentWindow()
      .setTitle(t.evalTitle)
      .catch(() => undefined);
  }, [t]);

  useEffect(() => {
    let stopped = false;
    (async () => {
      while (!stopped) {
        const found = await connect();
        if (stopped) return;
        if (found) return setConnection(found);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);

  return (
    <main className="eval-window">
      <header className="eval-head" data-tauri-drag-region>
        <h1>{t.evalTitle}</h1>
      </header>
      {connection ? <EvalTest connection={connection} /> : <WaveLoading label={t.loading} />}
    </main>
  );
}

function EvalTest({ connection }: { connection: Connection }) {
  const t = useMessages();
  const [sets, setSets] = useState<SetSummary[] | 'failed' | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [view, setView] = useState<SetView | null>(null);
  const [source, setSource] = useState<EvalSource>('jarvis');
  const [notice, setNotice] = useState<string | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [models, setModels] = useState<VoiceModel[]>([]);
  const [ticked, setTicked] = useState<string[]>([]);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const reload = useCallback(
    async (pick?: string) => {
      const found = await readEvalSets(connection);
      setSets(found ?? 'failed');
      const id = pick ?? chosen ?? found?.[0]?.id ?? null;
      setChosen(id);
      setView(id ? await readEvalSet(connection, id) : null);
    },
    [connection, chosen],
  );

  useEffect(() => {
    let stopped = false;
    (async () => {
      for (let tries = 1; !stopped; tries += 1) {
        if ((await readEvalSets(connection)) !== null || tries >= FIRST_READ_TRIES) break;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      if (!stopped) await reload();
    })();
    return () => {
      stopped = true;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- read once the window has its line, not on each pick
  }, [connection]);

  const language = view?.set.language;
  useEffect(() => {
    if (!language) return;
    readVoiceSettings(language)
      .then((settings) => {
        const usable = forLanguage(settings.models, language).filter((m) => m.installed);
        setModels(usable);
        setTicked((was) => {
          const kept = was.filter((id) => usable.some((m) => m.id === id));
          return kept.length > 0 ? kept : usable.map((m) => m.id);
        });
      })
      .catch(() => setModels([]));
  }, [language]);

  const record = useCallback(
    (set: string, index: number | null) =>
      invoke('eval_record', { set, index }).then(
        () => true,
        (error: unknown) => {
          setNotice(String(error) === 'not listening' ? t.evalNotListening : t.evalNotKept);
          setReading(null);
          return false;
        },
      ),
    [t],
  );
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const doneRef = useRef<number[]>([]);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const stop = listen<Recorded>(EVENTS.evalRecorded, ({ payload }) => {
      const current = viewRef.current;
      if (!current || payload.set !== current.set.id || payload.index !== readingRef.current) return;
      if (payload.error) {
        setNotice(t.evalNotKept);
        void record(payload.set, payload.index);
        return;
      }
      const recorded = [...new Set([...current.recorded, payload.index])];
      setView({ ...current, recorded });
      doneRef.current = [...doneRef.current, payload.index];
      const next = nextToRead(current.set.sentences.length, doneRef.current, payload.index + 1);
      setReading(next);
      if (next !== null) void record(payload.set, next);
    });
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, [record, t]);
  useEffect(() => {
    const stop = () => {
      const current = viewRef.current;
      if (readingRef.current !== null && current) void invoke('eval_record', { set: current.set.id, index: null });
    };
    const hidden = () => {
      if (document.visibilityState !== 'hidden') return;
      stop();
      setReading(null);
    };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      stop();
    };
  }, []);

  const readFrom = async (index: number | null) => {
    if (!view) return;
    setNotice(null);
    if (index === null || index < 0 || index >= view.set.sentences.length) {
      setReading(null);
      await invoke('eval_record', { set: view.set.id, index: null }).catch(() => undefined);
      return;
    }
    setReading(index);
    await record(view.set.id, index);
  };

  useEffect(() => {
    void invoke<RunProgress>('eval_progress')
      .then((now) => {
        if (now.running) setProgress(now);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!progress?.running) return;
    const timer = setInterval(() => {
      void invoke<RunProgress>('eval_progress').then((next) => {
        setProgress(next);
        if (!next.running) {
          if (next.error) setNotice(t.evalRunFailed);
          void reload();
        }
      });
    }, 500);
    return () => clearInterval(timer);
  }, [progress?.running, reload, t]);

  const run = async () => {
    if (!view || ticked.length === 0) return;
    setNotice(null);
    const words = await readVocabulary(connection);
    try {
      await invoke('eval_run', { set: view.set.id, models: ticked, hint: recognitionHint(words ?? []) });
      setProgress({ running: true, set: view.set.id, done: 0, total: 1, model: null, run: null, error: null });
    } catch {
      setNotice(t.evalRunFailed);
    }
  };

  const collect = async () => {
    setNotice(null);
    const made = await makeEvalSet(connection, source);
    if (made === 'none') setNotice(t.evalNoSentences);
    else if (made === null) setNotice(t.evalNotKept);
    else {
      setReading(null);
      await reload(made.set.id);
    }
  };

  if (sets === null) return <WaveLoading label={t.loading} />;
  if (sets === 'failed') return <p className="error">{t.evalUnreadable}</p>;

  const count = view?.set.sentences.length ?? 0;
  const recorded = view?.recorded.length ?? 0;
  const latest = view?.runs[0];
  const running = progress?.running === true;

  return (
    <div className="eval">
      <div className="eval-row">
        <SelectField
          label={t.evalSource}
          value={source}
          choices={EVAL_SOURCES.map((value) => ({ value, label: sourceName(t, value) }))}
          onPick={(value) => setSource(value as EvalSource)}
        />
        <Button type="button" onClick={() => void collect()} disabled={reading !== null || running}>
          {t.evalCollect}
        </Button>
      </div>
      {sets.length > 0 && chosen ? (
        <SelectField
          label={t.evalSet}
          value={chosen}
          disabled={reading !== null || running}
          choices={sets.map((set) => ({
            value: set.id,
            label: t.evalSetName(
              set.createdAt.slice(0, 16).replace('T', ' '),
              sourceName(t, set.source),
              set.recorded,
              set.count,
            ),
          }))}
          onPick={(id) => void reload(id)}
        />
      ) : null}
      {view ? (
        reading !== null ? (
          <div className="eval-reading" aria-live="polite">
            <span className="eval-count">
              <Mic size={14} aria-hidden />
              {t.evalCount(reading + 1, count)}
            </span>
            <p className="eval-sentence">{view.set.sentences[reading]}</p>
            <div className="eval-buttons">
              <Button
                type="button"
                aria-label={t.evalBack}
                onClick={() => void readFrom(reading - 1)}
                disabled={reading === 0}
              >
                <SkipBack size={14} aria-hidden />
              </Button>
              <Button
                type="button"
                aria-label={t.evalSkip}
                onClick={() => void readFrom(reading + 1 < count ? reading + 1 : null)}
              >
                <SkipForward size={14} aria-hidden />
              </Button>
              <Button type="button" onClick={() => void readFrom(null)}>
                <Square size={14} aria-hidden />
                {t.evalStop}
              </Button>
            </div>
          </div>
        ) : (
          <div className="eval-row">
            <span className="eval-count">{t.evalCount(recorded, count)}</span>
            <Button
              type="button"
              disabled={running}
              onClick={() => {
                doneRef.current = recorded < count ? [...view.recorded] : [];
                void readFrom(nextToRead(count, doneRef.current, 0) ?? 0);
              }}
            >
              <Mic size={14} aria-hidden />
              {recorded < count ? t.evalRead : t.evalReadAgain}
            </Button>
          </div>
        )
      ) : null}
      {view && recorded > 0 && reading === null ? (
        models.length === 0 ? (
          <p className="settings-note">{t.evalNoModels}</p>
        ) : (
          <>
            <CheckboxGroup
              className="eval-models"
              value={ticked}
              onValueChange={(value) => setTicked([...value])}
              disabled={running}
            >
              {models.map((model) => (
                <label key={model.id} className="eval-model">
                  <Checkbox value={model.id}>
                    <CheckboxIndicator />
                  </Checkbox>
                  {model.name}
                </label>
              ))}
            </CheckboxGroup>
            <div className="eval-row">
              {running && progress ? (
                <Progress
                  className="eval-progress"
                  max={Math.max(progress.total, 1)}
                  value={progress.done}
                  aria-label={t.evalRunning}
                >
                  <ProgressTrack>
                    <ProgressIndicator />
                  </ProgressTrack>
                </Progress>
              ) : (
                <span />
              )}
              <Button type="button" onClick={() => void run()} disabled={running || ticked.length === 0}>
                <Play size={14} aria-hidden />
                {t.evalRun}
              </Button>
            </div>
          </>
        )
      ) : null}
      {notice ? (
        <p className="error" role="status">
          {notice}
        </p>
      ) : null}
      {latest && latest.results.length > 0 ? (
        <table className="eval-table" aria-label={t.evalTitle}>
          <thead>
            <tr>
              <th scope="col">{t.evalModel}</th>
              <th scope="col">{t.evalWithout}</th>
              <th scope="col">{t.evalWith}</th>
              <th scope="col">{t.evalTime}</th>
            </tr>
          </thead>
          <tbody>
            {byModel(latest.results).map((row) => {
              const shownResult = row.with ?? row.without;
              const ms = row.without?.ms ?? row.with?.ms ?? null;
              return (
                <Fragment key={row.model}>
                  <tr>
                    <th scope="row">
                      <button
                        type="button"
                        className="eval-open"
                        aria-expanded={open === row.model}
                        onClick={() => setOpen(open === row.model ? null : row.model)}
                      >
                        {row.name}
                      </button>
                    </th>
                    <td>{rateCell(t, row.without)}</td>
                    <td>{rateCell(t, row.with)}</td>
                    <td>{ms === null ? '–' : `${(ms / 1000).toFixed(2)} s`}</td>
                  </tr>
                  {open === row.model && shownResult ? (
                    <tr className="eval-detail">
                      <td colSpan={4}>
                        <ol>
                          {shownResult.items.map((item) => (
                            <li key={item.index} value={item.index + 1}>
                              <span>{item.sentence}</span>
                              <span className={item.edits > 0 ? 'eval-heard-off' : 'eval-heard'}>
                                {item.heard || '–'}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
