import { describe, expect, it } from 'vitest';

import { en } from '../../app/i18n/en.ts';
import { localInput, runsShown, weekOf, whenText } from '../../app/schedule-week.ts';
import type { ScheduleView } from '../../src/schedule.ts';

function schedule(id: string, fields: Partial<ScheduleView>): ScheduleView {
  return {
    id,
    name: id,
    when: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:00' },
    prompt: 'x',
    on: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    handledUntil: '2026-12-01T00:00:00.000Z',
    lastRun: null,
    next: null,
    ...fields,
  };
}

const words = {
  everyDay: en.scheduleEveryDay,
  weekdays: en.scheduleWeekdays,
  dayName: en.scheduleDayName,
  once: en.scheduleOnce,
  weekly: en.scheduleWeekly,
};

describe('the week of schedules', () => {
  it('lays the next seven days out from today, each run on its day in time order, and leaves out what is off', () => {
    const now = new Date(2026, 11, 5, 12);
    const week = weekOf(
      [
        schedule('briefing', {}),
        schedule('review', { when: { kind: 'weekly', days: [1], time: '06:30' } }),
        schedule('dentist', { when: { kind: 'once', at: new Date(2026, 11, 6, 0, 0).toISOString() } }),
        schedule('off', { on: false }),
      ],
      now,
    );

    expect(week).toHaveLength(7);
    expect(week[0]?.day).toEqual(new Date(2026, 11, 5));
    expect(week.map((day) => day.runs.map((run) => `${run.name}@${run.at.getHours()}:${run.at.getMinutes()}`))).toEqual(
      [
        [],
        ['dentist@0:0'],
        ['review@6:30', 'briefing@7:0'],
        ['briefing@7:0'],
        ['briefing@7:0'],
        ['briefing@7:0'],
        ['briefing@7:0'],
      ],
    );
  });

  it('says when a schedule runs in a few words', () => {
    expect(whenText({ kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:00' }, words)).toBe('Weekdays 07:00');
    expect(whenText({ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '21:30' }, words)).toBe('Every day 21:30');
    expect(whenText({ kind: 'weekly', days: [0, 6], time: '09:00' }, words)).toBe('Sun Sat 09:00');
    expect(whenText({ kind: 'once', at: new Date(2026, 11, 8, 9, 5).toISOString() }, words)).toBe('Once, 12/8 9:05');
    expect(localInput(new Date(2026, 0, 2, 3, 4))).toBe('2026-01-02T03:04');
  });

  it("shows a busy day's first runs and folds the rest, but never folds just one", () => {
    expect([0, 1, 3, 4, 5, 9].map(runsShown)).toEqual([0, 1, 3, 4, 3, 3]);
  });
});
