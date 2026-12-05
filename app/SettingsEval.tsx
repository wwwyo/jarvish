// Debug mode's transcription test, in the settings window's debug section while debug mode is on: sentences the
// owner said lately (Jarvis's own conversations or the prompts typed to Claude Code, collected by the wrapper,
// wrapper/transcription-eval.ts), read aloud one after another with the panel listening as always, no click between
// them: each turn the owner ends is kept as that sentence's recording (src-tauri/src/eval.rs) and the next sentence
// shows. Then the models the owner ticks transcribe every recording, without the vocabulary and with it, and the
// table shows each one's error rate (characters for Japanese, words otherwise) and how long a sentence took; a row
// opens to what it heard of each sentence. Everything stays on the Mac.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@ui-sdk/react/button';
import { Checkbox, CheckboxGroup, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Progress, ProgressIndicator, ProgressTrack } from '@ui-sdk/react/progress';
import { AudioLines, Mic, Play, SkipBack, SkipForward, Square } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';

import { EVAL_SOURCES, type EvalSource, type ScoredResult } from '../src/transcription-eval.ts';
import type { SetSummary, SetView } from '../wrapper/transcription-eval.ts';
import { SelectField } from './form-parts.tsx';
import { type Messages, useMessages } from './i18n/index.ts';
import { forLanguage, readVoiceSettings, type VoiceModel } from './voice-choices.ts';
import { recognitionHint } from './voice-words.ts';
import { type Connection, makeEvalSet, readEvalSet, readEvalSets, readVocabulary } from './wrapper.ts';

/** How a run under way is going (eval.rs's Progress). */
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

/** The first sentence not yet read at or after `from`, else null. */
export function nextToRead(count: number, recorded: readonly number[], from: number): number | null {
  const done = new Set(recorded);
  for (let index = from; index < count; index++) if (!done.has(index)) return index;
  return null;
}

/** An error rate as the table shows it. */
export function percent(rate: number | null): string {
  return rate === null ? '–' : `${(rate * 100).toFixed(1)}%`;
}

/** A run's results as rows: one per model, its rate without the vocabulary and with it. */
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

/** A pass's rate, with how many sentences it could not transcribe. */
function rateCell(t: Messages, result: ScoredResult | undefined): string {
  if (!result) return '–';
  return result.failed > 0 ? `${percent(result.rate)} · ${t.evalFailed(result.failed)}` : percent(result.rate);
}

function sourceName(t: Messages, source: EvalSource): string {
  return source === 'jarvis' ? t.evalFromJarvis : t.evalFromClaude;
}

export function EvalSection({ connection, shown }: { connection: Connection; shown?: number }) {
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
    void shown;
    void reload();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- read again when the window is shown, not on each pick
  }, [connection, shown]);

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

  // Reading: keep the owner's next turn as this sentence, and move on when it is kept.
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
  // The sentences done in this reading: the recorded ones when reading on, none when reading the set again.
  const doneRef = useRef<number[]>([]);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const stop = listen<Recorded>('eval-recorded', ({ payload }) => {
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
  // Leaving the section, or closing the window (which only hides it), stops keeping turns, so the owner's talk goes
  // to Jarvis again.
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

  // A run that went on while the section was away is picked up again.
  useEffect(() => {
    void invoke<RunProgress>('eval_progress')
      .then((now) => {
        if (now.running) setProgress(now);
      })
      .catch(() => undefined);
  }, []);

  // A run: poll how it goes until it ends, then read the set again for its scores.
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

  if (sets === null) return null;
  if (sets === 'failed') return <p className="error">{t.evalUnreadable}</p>;

  const count = view?.set.sentences.length ?? 0;
  const recorded = view?.recorded.length ?? 0;
  const latest = view?.runs[0];
  const running = progress?.running === true;

  return (
    <div className="eval">
      <h3 className="eval-title">
        <AudioLines size={14} aria-hidden />
        {t.evalTitle}
      </h3>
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
