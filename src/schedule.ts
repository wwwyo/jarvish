export const SCHEDULE_ID = /^s-[0-9a-f]{8}$/;

export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export type ScheduleWhen = { kind: 'once'; at: string } | { kind: 'weekly'; days: Weekday[]; time: string };

export interface Schedule {
  id: string;
  name: string;
  when: ScheduleWhen;
  prompt: string;
  on: boolean;
  createdAt: string;
  handledUntil: string;
  lastRun: string | null;
}

export interface ScheduleView extends Schedule {
  next: string | null;
}

const DAY_MS = 86_400_000;

function at(day: Date, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  const due = new Date(day);
  due.setHours(hours, minutes, 0, 0);
  return due;
}

export function dueTimes(when: ScheduleWhen, from: Date, to: Date): Date[] {
  if (when.kind === 'once') {
    const due = new Date(when.at);
    return due > from && due <= to ? [due] : [];
  }
  const days = new Set<number>(when.days);
  const found: Date[] = [];
  const day = new Date(from);
  day.setHours(0, 0, 0, 0);
  for (; day <= to; day.setDate(day.getDate() + 1)) {
    if (!days.has(day.getDay())) continue;
    const due = at(day, when.time);
    if (due > from && due <= to) found.push(due);
  }
  return found;
}

export function latestDue(when: ScheduleWhen, since: Date, now: Date): Date | null {
  const from = when.kind === 'weekly' ? new Date(Math.max(since.getTime(), now.getTime() - 8 * DAY_MS)) : since;
  return dueTimes(when, from, now).at(-1) ?? null;
}

export function nextDue(when: ScheduleWhen, after: Date): Date | null {
  if (when.kind === 'once') {
    const due = new Date(when.at);
    return due > after ? due : null;
  }
  return dueTimes(when, after, new Date(after.getTime() + 8 * DAY_MS))[0] ?? null;
}
