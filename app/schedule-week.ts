import { dueTimes, type ScheduleView, type ScheduleWhen, type Weekday } from '../src/schedule.ts';

export const WEEK_DAYS = 7;

export const RUNS_SHOWN = 3;

export interface DayRun {
  id: string;
  name: string;
  at: Date;
}

export interface WeekDay {
  day: Date;
  runs: DayRun[];
}

export function weekOf(schedules: readonly ScheduleView[], now: Date): WeekDay[] {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: WEEK_DAYS }, (_, index) => {
    const day = new Date(start);
    day.setDate(start.getDate() + index);
    return { day, runs: [] as DayRun[] };
  });
  const end = new Date(start);
  end.setDate(start.getDate() + WEEK_DAYS);
  const from = new Date(start.getTime() - 1);
  for (const schedule of schedules) {
    if (!schedule.on) continue;
    for (const at of dueTimes(schedule.when, from, new Date(end.getTime() - 1))) {
      const index = Math.round((dayStart(at).getTime() - start.getTime()) / 86_400_000);
      days[index]?.runs.push({ id: schedule.id, name: schedule.name, at });
    }
  }
  for (const day of days) day.runs.sort((a, b) => a.at.getTime() - b.at.getTime());
  return days;
}

export function runsShown(count: number): number {
  return count > RUNS_SHOWN + 1 ? RUNS_SHOWN : count;
}

function dayStart(date: Date): Date {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  return day;
}

export function clock(date: Date): string {
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function localInput(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

export interface WhenWords {
  everyDay: string;
  weekdays: string;
  dayName: (day: number) => string;
  once: (date: string) => string;
  weekly: (days: string, time: string) => string;
}

const WORKDAYS: readonly Weekday[] = [1, 2, 3, 4, 5];

export function whenText(when: ScheduleWhen, words: WhenWords): string {
  if (when.kind === 'once') {
    const at = new Date(when.at);
    return words.once(`${at.getMonth() + 1}/${at.getDate()} ${clock(at)}`);
  }
  const days =
    when.days.length === WEEK_DAYS
      ? words.everyDay
      : when.days.length === WORKDAYS.length && WORKDAYS.every((day) => when.days.includes(day))
        ? words.weekdays
        : when.days.map((day) => words.dayName(day)).join(' ');
  return words.weekly(days, when.time);
}
