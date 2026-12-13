import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { dueTimes, latestDue, nextDue, type ScheduleWhen } from '../../src/schedule.ts';
import type { HarnessContext } from '../../wrapper/harness.ts';
import { Inbox } from '../../wrapper/inbox.ts';
import { SCHEDULE_INSTRUCTIONS } from '../../wrapper/instructions.ts';
import { type Schedule, scheduledReport, scheduledTask, scheduleLine, Schedules } from '../../wrapper/schedules.ts';
import { Store } from '../../wrapper/store.ts';
import { en } from '../../wrapper/words/index.ts';
import { SCHEDULE_ACTION_TIMEOUT_MS, WORK_ACTION_TIMEOUT_MS, Works } from '../../wrapper/work.ts';
import { clientHeaders, eventsOf, FakeHarness, HOST, noOAuth, type Setup, setup, waitFor } from './helpers.ts';

const dirs: string[] = [];
let current: Setup | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await current?.cleanup();
  current = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function local(year: number, month: number, day: number, hours = 0, minutes = 0): Date {
  return new Date(year, month - 1, day, hours, minutes);
}

const WEEKDAYS_7: ScheduleWhen = { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:00' };

describe('when a schedule is due', () => {
  it('finds the weekly times in a span, in local time', () => {
    const found = dueTimes(WEEKDAYS_7, local(2026, 12, 4, 8), local(2026, 12, 9, 8));
    expect(found).toEqual([local(2026, 12, 7, 7), local(2026, 12, 8, 7), local(2026, 12, 9, 7)]);
  });

  it('takes only the latest of the runs missed while asleep', () => {
    expect(latestDue(WEEKDAYS_7, local(2026, 12, 1, 8), local(2026, 12, 4, 9))).toEqual(local(2026, 12, 4, 7));
    expect(latestDue(WEEKDAYS_7, local(2026, 12, 4, 7, 30), local(2026, 12, 4, 9))).toBeNull();
  });

  it('gives the next time, and none for a run once that has passed', () => {
    expect(nextDue(WEEKDAYS_7, local(2026, 12, 4, 8))).toEqual(local(2026, 12, 7, 7));
    const once: ScheduleWhen = { kind: 'once', at: local(2026, 12, 5, 9).toISOString() };
    expect(nextDue(once, local(2026, 12, 4))).toEqual(local(2026, 12, 5, 9));
    expect(nextDue(once, local(2026, 12, 6))).toBeNull();
  });
});

function schedulesAt(start: Date) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-schedules-'));
  dirs.push(dir);
  const store = new Store(join(dir, 'jarvis.sqlite'));
  let now = start;
  const runs: { schedule: Schedule; due: Date; now: Date }[] = [];
  const open = () =>
    new Schedules({ store, now: () => now, run: (schedule, due, at) => runs.push({ schedule, due, now: at }) });
  return {
    store,
    schedules: open(),
    open,
    runs,
    to: (next: Date) => {
      now = next;
    },
  };
}

describe('the schedules', () => {
  it('runs a weekly schedule once at its time, and again the next day', () => {
    const it = schedulesAt(local(2026, 12, 7, 6, 30));
    const briefing = it.schedules.add({ name: 'Morning briefing', when: WEEKDAYS_7, prompt: 'Brief me.' });

    it.schedules.check();
    it.to(local(2026, 12, 7, 7, 0));
    it.schedules.check();
    it.schedules.check();
    it.to(new Date(2026, 11, 8, 7, 0, 30));
    it.schedules.check();

    expect(it.runs.map((run) => [run.schedule.id, run.due])).toEqual([
      [briefing.id, local(2026, 12, 7, 7)],
      [briefing.id, local(2026, 12, 8, 7)],
    ]);
  });

  it('runs what it missed while the Mac slept once when it wakes, and says it is late', () => {
    const it = schedulesAt(local(2026, 12, 3, 22));
    it.schedules.add({ name: 'Morning briefing', when: WEEKDAYS_7, prompt: 'Brief me.' });

    it.to(local(2026, 12, 7, 9, 15));
    it.schedules.check();

    expect(it.runs).toHaveLength(1);
    const run = it.runs[0] as (typeof it.runs)[number];
    expect(run.due).toEqual(local(2026, 12, 7, 7));
    expect(scheduledTask(run.schedule, run.due, run.now)).toContain(
      'due at 2026-12-07 07:00, starting late at 2026-12-07 09:15 because the Mac was asleep or Jarvis was off',
    );
  });

  it('runs what came due while Jarvis was off once it starts, and not again after a restart', () => {
    const it = schedulesAt(local(2026, 12, 7, 6));
    it.schedules.add({ name: 'Morning briefing', when: WEEKDAYS_7, prompt: 'Brief me.' });

    it.to(local(2026, 12, 7, 8));
    it.open().check();
    it.open().check();

    expect(it.runs).toHaveLength(1);
  });

  it('runs a schedule once only once and then turns it off', () => {
    const it = schedulesAt(local(2026, 12, 7, 6));
    const reminder = it.schedules.add({
      name: 'Call the dentist',
      when: { kind: 'once', at: '2026-12-07T10:00' },
      prompt: 'Remind me to call the dentist.',
    });

    it.to(local(2026, 12, 7, 10, 1));
    it.schedules.check();
    it.to(local(2026, 12, 8, 10, 1));
    it.schedules.check();

    expect(it.runs).toHaveLength(1);
    expect(it.schedules.get(reminder.id)).toMatchObject({
      on: false,
      lastRun: local(2026, 12, 7, 10, 1).toISOString(),
    });
  });

  it('refuses a run once in the past, and does not run a time that passed before a change', () => {
    const it = schedulesAt(local(2026, 12, 7, 9));
    expect(() =>
      it.schedules.add({ name: 'Late', when: { kind: 'once', at: '2026-12-07T08:00' }, prompt: 'x' }),
    ).toThrow('has already passed');
    const off = it.schedules.add({ name: 'Briefing', when: WEEKDAYS_7, prompt: 'Brief me.', on: false });

    it.to(local(2026, 12, 8, 9));
    it.schedules.check();
    it.schedules.change(off.id, { on: true });
    it.schedules.check();

    expect(it.runs).toEqual([]);
  });

  it('keeps a run that came due when a save sends the same time again, and lets a past run once be renamed', () => {
    const it = schedulesAt(local(2026, 12, 7, 6));
    const briefing = it.schedules.add({ name: 'Briefing', when: WEEKDAYS_7, prompt: 'Brief me.' });
    const reminder = it.schedules.add({ name: 'Dentist', when: { kind: 'once', at: '2026-12-07T08:00' }, prompt: 'x' });

    it.to(local(2026, 12, 7, 9));
    it.schedules.change(briefing.id, { name: 'Morning briefing', when: { ...WEEKDAYS_7, days: [5, 4, 3, 2, 1] } });
    it.schedules.check();
    const renamed = it.schedules.change(reminder.id, {
      name: 'Call the dentist',
      when: { kind: 'once', at: reminder.when.kind === 'once' ? reminder.when.at : '' },
    });

    expect(it.runs.map((run) => [run.schedule.name, run.due])).toEqual([
      ['Morning briefing', local(2026, 12, 7, 7)],
      ['Dentist', local(2026, 12, 7, 8)],
    ]);
    expect(renamed).toMatchObject({ name: 'Call the dentist', on: false });
  });

  it('shows a long prompt short in the list, and whole when read', () => {
    const view = {
      ...schedulesAt(local(2026, 12, 7)).schedules.add({ name: 'Long', when: WEEKDAYS_7, prompt: 'p'.repeat(400) }),
      next: null,
    };
    expect(scheduleLine(view)).toContain(`${'p'.repeat(300)}… (schedule_read)`);
    expect(scheduleLine(view, true)).toContain('p'.repeat(400));
  });

  it('lets the owner add, list, change and remove schedules from the app', async () => {
    current = setup(new FakeHarness());
    const s = current;
    const schedules = new Schedules({ store: s.store, run: () => undefined });
    const { createApp } = await import('../../wrapper/app.ts');
    const app = createApp({
      conversations: s.conversations,
      clientToken: 'client-token-for-tests',
      port: 8790,
      vocabulary: s.store,
      language: s.store,
      extensions: s.store,
      oauth: noOAuth(s.store),
      allowedOrigins: [`http://${HOST}`],
      schedules,
      spaces: s.spaces,
    });

    const added = await app.request('/schedules', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ name: 'Briefing', when: WEEKDAYS_7, prompt: 'Brief me.' }),
    });
    const { schedule } = (await added.json()) as { schedule: Schedule };
    const changed = await app.request(`/schedules/${schedule.id}`, {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ on: false }),
    });
    const listed = (await (await app.request('/schedules', { headers: clientHeaders() })).json()) as {
      schedules: (Schedule & { next: string | null })[];
    };
    const past = await app.request('/schedules', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ name: 'Late', when: { kind: 'once', at: '2000-01-01T00:00' }, prompt: 'x' }),
    });
    const removed = await app.request(`/schedules/${schedule.id}`, { method: 'DELETE', headers: clientHeaders() });
    const anonymous = await app.request('/schedules', { headers: { host: HOST } });

    expect(added.status).toBe(201);
    expect(changed.status).toBe(200);
    expect(listed.schedules).toMatchObject([{ id: schedule.id, on: false, next: null }]);
    expect(past.status).toBe(422);
    expect(removed.status).toBe(200);
    expect(schedules.list()).toEqual([]);
    expect(anonymous.status).toBe(401);
  });
});

describe('a scheduled run', () => {
  function running() {
    const harness = new FakeHarness();
    const held: { context: HarnessContext; turnId: string }[] = [];
    harness.onSend = (context, turnId) => {
      held.push({ context, turnId });
    };
    current = setup(harness, { inbox: true });
    const s = current;
    const inbox = s.inbox as Inbox;
    const works = new Works({
      harness,
      host: s.conversations,
      events: () => s.store.workEvents(),
      mcpUrl: `http://${HOST}/mcp`,
      model: null,
      language: () => s.store.language(),
      scheduled: (_conversationId, work) =>
        inbox.put({
          kind: 'report',
          key: `schedule:${work.schedule}`,
          title: work.title,
          body: scheduledReport(work, en.scheduled),
        }),
    });
    const finish = (text: string) => {
      const last = held.at(-1) as { context: HarnessContext; turnId: string };
      last.context.emit({ type: 'text-delta', turnId: last.turnId, text });
      last.context.emit({ type: 'turn-end', turnId: last.turnId, reason: 'completed' });
    };
    return { s, harness, inbox, works, held, finish };
  }

  it('runs unattended with its own instructions, asking before what others see, and waits up to 12 hours for an answer', async () => {
    const { works, held } = running();
    await works.start('main', 'Morning briefing', 'Brief me.', { schedule: 's-0000abcd' });
    const context = (held[0] as { context: HarnessContext }).context;

    expect(context.instructions).toBe(SCHEDULE_INSTRUCTIONS);
    expect(context.permissionMode).toBe('default');
    expect(context.actionTimeoutMs).toBe(SCHEDULE_ACTION_TIMEOUT_MS);
    await works.close();
  });

  it('puts its result in the inbox without speaking, and the next run folds the one before', async () => {
    const { s, inbox, works, finish } = running();

    await works.start('main', 'Morning briefing', 'Brief me.', { schedule: 's-0000abcd' });
    finish('Rain after noon.');
    await waitFor(() => inbox.list().length === 1);
    await works.start('main', 'Morning briefing', 'Brief me.', { schedule: 's-0000abcd' });
    finish('Sunny all day.');
    await waitFor(() => inbox.list()[0]?.body === 'Sunny all day.');

    expect(inbox.list()).toMatchObject([{ kind: 'report', title: 'Morning briefing', folded: 1 }]);
    const said = eventsOf(s.store, 'main').filter((event) => event.type === 'turn-start' || event.type === 'turn-add');
    expect(said).toEqual([]);
    expect(works.list('main').every((work) => work.reported)).toBe(true);
    await works.close();
  });

  it('says in the inbox that a run was stopped, with what it had so far', async () => {
    const { inbox, works, held } = running();
    const work = await works.start('main', 'Morning briefing', 'Brief me.', { schedule: 's-0000abcd' });
    const last = held[0] as { context: HarnessContext; turnId: string };
    last.context.emit({ type: 'text-delta', turnId: last.turnId, text: 'Weather: rain.' });

    await works.stop('main', work.id);

    expect(inbox.list()).toMatchObject([
      { kind: 'report', title: 'Morning briefing', body: 'This run was stopped.\n\nWeather: rain.' },
    ]);
    await works.close();
  });

  it('keeps a question nobody answered for 12 hours as missed in the inbox', async () => {
    const { inbox, works, held } = running();
    await works.start('main', 'Weekly mail', 'Send the weekly mail.', { schedule: 's-0000abcd' });
    const context = (held[0] as { context: HarnessContext }).context;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const asked = context.action({
      kind: 'permission',
      question: 'Send the weekly mail?',
      options: [{ id: 'allow', label: 'Allow' }],
    });
    vi.advanceTimersByTime(WORK_ACTION_TIMEOUT_MS);
    const missedAfterHalfAnHour = inbox.list().length;
    vi.advanceTimersByTime(SCHEDULE_ACTION_TIMEOUT_MS - WORK_ACTION_TIMEOUT_MS);

    expect(missedAfterHalfAnHour).toBe(0);
    expect(await asked).toBeNull();
    expect(inbox.list()).toMatchObject([{ kind: 'missed', title: 'Send the weekly mail?' }]);
    vi.useRealTimers();
    await works.close();
  });

  it('says in the inbox when a run did not finish', () => {
    expect(scheduledReport({ state: 'failed', report: '' }, en.scheduled)).toBe(
      'This run did not finish.\n\nIt left no report.',
    );
    expect(scheduledReport({ state: 'done', report: ' Sunny. ' }, en.scheduled)).toBe('Sunny.');
  });
});
