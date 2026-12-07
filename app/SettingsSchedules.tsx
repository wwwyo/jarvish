import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Textarea } from '@ui-sdk/react/textarea';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { type ScheduleView, type ScheduleWhen, TIME, type Weekday, WEEKDAYS } from '../src/schedule.ts';
import { LabeledField } from './form-parts.tsx';
import { useMessages } from './i18n/index.ts';
import { clock, localInput, runsShown, weekOf, whenText } from './schedule-week.ts';
import {
  type Connection,
  readSchedules,
  removeSchedule,
  saveSchedule,
  type ScheduleDraft,
  type ScheduleSaved,
} from './wrapper.ts';

const POLL_MS = 30_000;

type Editing = { id: string | null; draft: ScheduleDraft } | null;

export function SchedulesSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [schedules, setSchedules] = useState<ScheduleView[] | 'failed' | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [changed, setChanged] = useState(0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let stopped = false;
    const read = () => {
      setNow(new Date());
      void readSchedules(connection).then((read) => {
        if (!stopped) setSchedules((before) => read ?? (before === null ? 'failed' : before));
      });
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [connection, shown, changed]);

  if (schedules === null) return null;
  if (schedules === 'failed') return <p className="error">{t.schedulesUnreadable}</p>;

  const reread = () => setChanged((count) => count + 1);
  const words = {
    everyDay: t.scheduleEveryDay,
    weekdays: t.scheduleWeekdays,
    dayName: t.scheduleDayName,
    once: t.scheduleOnce,
    weekly: t.scheduleWeekly,
  };

  return (
    <>
      <p className="settings-note">{t.schedulesAbout}</p>
      {schedules.length === 0 ? (
        <p className="settings-empty">{t.schedulesEmpty}</p>
      ) : (
        <ol className="schedule-week row-list" aria-label={t.schedulesWeek}>
          {weekOf(schedules, now).map(({ day, runs }, index) => {
            const visible = runsShown(runs.length);
            return (
              <li
                key={day.toISOString()}
                className="schedule-day"
                data-today={index === 0 ? '' : undefined}
                data-empty={runs.length === 0 ? '' : undefined}
              >
                <span className="schedule-day-name">
                  <span>{index === 0 ? t.scheduleToday : t.scheduleDayName(day.getDay())}</span>
                  <span>{day.getDate()}</span>
                </span>
                <ul>
                  {runs.slice(0, visible).map((run) => (
                    <li key={`${run.id}-${run.at.toISOString()}`} className="schedule-run" title={run.name}>
                      <time dateTime={run.at.toISOString()}>{clock(run.at)}</time>
                      <span>{run.name}</span>
                    </li>
                  ))}
                  {runs.length > visible ? (
                    <li
                      className="schedule-run schedule-run-more"
                      title={runs
                        .slice(visible)
                        .map((run) => `${clock(run.at)} ${run.name}`)
                        .join(', ')}
                    >
                      <span>{t.scheduleMoreRuns(runs.length - visible)}</span>
                    </li>
                  ) : null}
                </ul>
              </li>
            );
          })}
        </ol>
      )}
      {schedules.length === 0 ? null : (
        <ul className="schedule-list row-list">
          {schedules.map((schedule) => (
            <li key={schedule.id} className="schedule-row" data-off={schedule.on ? undefined : ''}>
              <Switch
                checked={schedule.on}
                aria-label={schedule.name}
                onCheckedChange={(on) => void saveSchedule(connection, schedule.id, { on }).then(reread)}
              >
                <SwitchThumb />
              </Switch>
              <div className="schedule-row-text">
                <strong>{schedule.name}</strong>
                <span>
                  {whenText(schedule.when, words)}
                  {schedule.next ? ` · ${t.scheduleNext(clockAndDay(new Date(schedule.next), now))}` : ''}
                </span>
              </div>
              <Button
                data-variant="ghost"
                className="icon-button"
                aria-label={t.scheduleEdit}
                onClick={() =>
                  setEditing({
                    id: schedule.id,
                    draft: { name: schedule.name, when: schedule.when, prompt: schedule.prompt },
                  })
                }
              >
                <Pencil size={14} aria-hidden />
              </Button>
              <Button
                data-variant="ghost"
                className="icon-button"
                aria-label={t.scheduleRemove}
                onClick={() => void removeSchedule(connection, schedule.id).then(reread)}
              >
                <Trash2 size={14} aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <ScheduleEditor
          key={editing.id ?? 'new'}
          editing={editing}
          onSave={async (draft) => {
            const saved = await saveSchedule(connection, editing.id, draft);
            if (saved.ok) {
              setEditing(null);
              reread();
            }
            return saved;
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <Button
          className="with-icon schedule-add"
          data-variant="ghost"
          onClick={() => setEditing({ id: null, draft: blank() })}
        >
          <Plus size={14} aria-hidden />
          {t.scheduleAdd}
        </Button>
      )}
    </>
  );
}

function clockAndDay(date: Date, now: Date): string {
  const today = date.toDateString() === now.toDateString();
  return today ? clock(date) : `${date.getMonth() + 1}/${date.getDate()} ${clock(date)}`;
}

function blank(): ScheduleDraft {
  return { name: '', when: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:00' }, prompt: '' };
}

function ScheduleEditor({
  editing,
  onSave,
  onCancel,
}: {
  editing: NonNullable<Editing>;
  onSave: (draft: ScheduleDraft) => Promise<ScheduleSaved>;
  onCancel: () => void;
}) {
  const t = useMessages();
  const [draft, setDraft] = useState<ScheduleDraft>(editing.draft);
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const when = draft.when;
  const setWhen = (next: ScheduleWhen) => setDraft({ ...draft, when: next });
  const ready =
    draft.name.trim() !== '' &&
    draft.prompt.trim() !== '' &&
    (when.kind === 'once' ? when.at !== '' : when.days.length > 0 && TIME.test(when.time));

  const save = async () => {
    setSaving(true);
    const saved = await onSave({
      ...draft,
      when: when.kind === 'once' ? { kind: 'once', at: new Date(when.at).toISOString() } : when,
    });
    setSaving(false);
    setRefused(saved.ok ? null : (saved.reason ?? t.setupNotKept));
  };

  return (
    <form
      className="schedule-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void save();
      }}
    >
      <LabeledField label={t.scheduleName}>
        <Input
          value={draft.name}
          maxLength={80}
          placeholder={t.scheduleNameHint}
          onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
        />
      </LabeledField>
      <fieldset className="schedule-when">
        <legend>{t.scheduleWhen}</legend>
        <div className="schedule-kind">
          <Button
            type="button"
            data-variant="ghost"
            aria-pressed={when.kind === 'weekly'}
            onClick={() => setWhen(when.kind === 'weekly' ? when : blank().when)}
          >
            {t.scheduleRepeat}
          </Button>
          <Button
            type="button"
            data-variant="ghost"
            aria-pressed={when.kind === 'once'}
            onClick={() =>
              setWhen(when.kind === 'once' ? when : { kind: 'once', at: localInput(new Date(Date.now() + 3_600_000)) })
            }
          >
            {t.scheduleOneTime}
          </Button>
        </div>
        {when.kind === 'weekly' ? (
          <div className="schedule-days">
            {WEEKDAYS.map((day: Weekday) => {
              const picked = when.days.includes(day);
              return (
                <Button
                  key={day}
                  type="button"
                  data-variant="ghost"
                  aria-pressed={picked}
                  aria-label={t.scheduleDayFull(day)}
                  onClick={() =>
                    setWhen({
                      ...when,
                      days: picked
                        ? when.days.filter((it) => it !== day)
                        : [...when.days, day].toSorted((a, b) => a - b),
                    })
                  }
                >
                  {t.scheduleDayName(day)}
                </Button>
              );
            })}
            <Input
              type="time"
              aria-label={t.scheduleTime}
              value={when.time}
              onChange={(event) => setWhen({ ...when, time: event.currentTarget.value })}
            />
          </div>
        ) : (
          <LabeledField label={t.scheduleTime}>
            <Input
              type="datetime-local"
              value={when.at.includes('Z') ? localInput(new Date(when.at)) : when.at}
              onChange={(event) => setWhen({ kind: 'once', at: event.currentTarget.value })}
            />
          </LabeledField>
        )}
      </fieldset>
      <LabeledField label={t.schedulePrompt}>
        <Textarea
          value={draft.prompt}
          rows={5}
          maxLength={20_000}
          placeholder={t.schedulePromptHint}
          onChange={(event) => setDraft({ ...draft, prompt: event.currentTarget.value })}
        />
      </LabeledField>
      {refused ? <p className="settings-note-failed">{refused}</p> : null}
      <div className="schedule-editor-actions">
        <Button type="button" data-variant="secondary" onClick={onCancel}>
          {t.scheduleCancel}
        </Button>
        <Button type="submit" disabled={!ready || saving}>
          {t.scheduleSave}
        </Button>
      </div>
    </form>
  );
}
