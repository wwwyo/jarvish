import { afterEach, describe, expect, it } from 'vitest';

import { CommandSandbox } from '../../wrapper/claude-code/sandbox.ts';
import { Conversations } from '../../wrapper/conversations.ts';
import type { JarvisEvent } from '../../wrapper/events.ts';
import type { HarnessContext } from '../../wrapper/harness.ts';
import { WORK_INSTRUCTIONS } from '../../wrapper/instructions.ts';
import type { Work } from '../../wrapper/work.ts';
import { cutShort, resumedText, WORK_ACTION_TIMEOUT_MS, Works } from '../../wrapper/work.ts';
import { eventsOf, FakeHarness, HOST, type Setup, setup, waitFor, WORK_MODEL, worksFor } from './helpers.ts';

let current: Setup | null = null;
const extra: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const it of extra.splice(0)) await it.close();
  await current?.cleanup();
  current = null;
});

const isWork = (context: HarnessContext) => context.conversationId.startsWith('work-');

function started(harness = new FakeHarness()) {
  current = setup(harness, { works: true });
  return { s: current, harness, works: current.works as Works };
}

function of<T extends JarvisEvent['type']>(s: Setup, type: T) {
  return eventsOf(s.store, 'c1').filter((event): event is Extract<JarvisEvent, { type: T }> => event.type === type);
}

function holdWork(
  harness: FakeHarness,
  options: { conversation?: 'answer' | 'hold' } = {},
): { context: () => HarnessContext; turn: () => string } {
  let held: { context: HarnessContext; turnId: string } | null = null;
  harness.onSend = (context, turnId, text) => {
    if (isWork(context)) {
      held = { context, turnId };
      return;
    }
    if (options.conversation === 'hold') return;
    context.emit({ type: 'text-delta', turnId, text: `echo: ${text}` });
    context.emit({ type: 'turn-end', turnId, reason: 'completed' });
  };
  return {
    context: () => (held as { context: HarnessContext } | null)?.context ?? fail(),
    turn: () => (held as { turnId: string } | null)?.turnId ?? fail(),
  };
}

function fail(): never {
  throw new Error('the work has not been sent anything');
}

describe('work handed to its own session', () => {
  it('runs the task in a session of its own and tells the conversation how it ended', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => {
      if (isWork(context)) {
        context.emit({ type: 'tool', turnId, phase: 'start', name: 'Bash', label: 'Running the tests' });
        context.emit({ type: 'text-delta', turnId, text: 'All 12 tests pass.' });
      } else {
        context.emit({ type: 'text-delta', turnId, text: 'The tests pass.' });
      }
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    const { s, works } = started(harness);

    const work = await works.start('c1', 'Run the tests', 'Run every test in ~/code/app.');

    const context = harness.contexts.find(isWork) as HarnessContext;
    expect(context.conversationId).toBe(`work-${work.id}`);
    expect(context.instructions).toBe(WORK_INSTRUCTIONS);
    expect(context.model).toBe(WORK_MODEL);
    expect(context.actionTimeoutMs).toBe(WORK_ACTION_TIMEOUT_MS);
    expect(context.commands).toBeInstanceOf(CommandSandbox);
    expect(harness.sent[0]).toBe('Run every test in ~/code/app.');
    expect(of(s, 'work-step')).toEqual([{ type: 'work-step', workId: work.id, label: 'Running the tests' }]);
    expect(of(s, 'work-end')).toEqual([
      { type: 'work-end', workId: work.id, state: 'done', report: 'All 12 tests pass.' },
    ]);
    const told = await waitFor(() => of(s, 'turn-start').find((event) => event.work === work.id));
    expect(told.text).toContain('"Run the tests"');
    expect(told.text).toContain('All 12 tests pass.');
    await waitFor(() => works.get('c1', work.id)?.reported);
    expect(works.get('c1', work.id)).toMatchObject({ state: 'done', steps: 1 });
  });

  it('tells a turn already running, so the report waits for no one', async () => {
    const harness = new FakeHarness();
    const work = holdWork(harness, { conversation: 'hold' });
    const { s, works } = started(harness);
    await s.conversations.send('c1', 'hi', 'k1');
    const started_ = await works.start('c1', 'Tidy', 'Tidy the folder.');
    work.context().emit({ type: 'text-delta', turnId: work.turn(), text: 'Tidied.' });
    work.context().emit({ type: 'turn-end', turnId: work.turn(), reason: 'completed' });

    const added = await waitFor(() => of(s, 'turn-add').find((event) => event.work === started_.id));
    expect(added.text).toContain('Tidied.');
    expect(harness.added.at(-1)).toContain('Tidied.');
    expect(of(s, 'turn-start').filter((event) => event.work)).toEqual([]);
  });

  it('waits to report until the running turn can take it, and only then counts it told', async () => {
    const harness = new FakeHarness();
    harness.canAdd = false;
    const work = holdWork(harness, { conversation: 'hold' });
    const { s, works } = started(harness);
    await s.conversations.send('c1', 'hi', 'k1');
    const turnId = (of(s, 'turn-start')[0] as { turnId: string }).turnId;
    const conversation = harness.contexts.find((context) => !isWork(context)) as HarnessContext;
    expect(conversation.commands).toBe(false);
    const job = await works.start('c1', 'Tidy', 'Tidy the folder.');
    work.context().emit({ type: 'turn-end', turnId: work.turn(), reason: 'completed' });
    await new Promise((done) => setTimeout(done, 50));
    expect(works.get('c1', job.id)?.reported).toBe(false);

    conversation.emit({ type: 'turn-end', turnId, reason: 'completed' });
    await waitFor(() => of(s, 'turn-start').find((event) => event.work === job.id), 3_000);
    await waitFor(() => works.get('c1', job.id)?.reported);
  });

  it('does not count a report told when the conversation could not take it', async () => {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => {
      if (!isWork(context)) throw new Error('down');
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Tidy', 'Tidy the folder.');
    await waitFor(() => of(s, 'turn-start').find((event) => event.work === work.id));
    await new Promise((done) => setTimeout(done, 20));
    expect(works.get('c1', work.id)?.reported).toBe(false);
    expect(of(s, 'work-told')).toEqual([]);
  });

  it('takes the work up again after a restart, in the same session', async () => {
    const harness = new FakeHarness();
    holdWork(harness);
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Write the report', 'Write the quarterly report.');
    await works.close();

    const after = new FakeHarness();
    after.onSend = () => {};
    const again = worksFor(after, s.conversations, s.store);
    extra.push(again);
    expect(again.get('c1', work.id)).toMatchObject({ state: 'running', resumeId: `fake-work-${work.id}` });
    await again.resume();

    const context = after.contexts.find(isWork) as HarnessContext;
    expect(context.resumeId).toBe(`fake-work-${work.id}`);
    expect(after.sent).toEqual([resumedText('Write the quarterly report.')]);
  });

  it('runs restored work once, even when words reach it while it is being taken up again', async () => {
    const harness = new FakeHarness();
    holdWork(harness);
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Write the report', 'Write the quarterly report.');
    await works.close();

    const after = new FakeHarness();
    after.onSend = () => {};
    const again = worksFor(after, s.conversations, s.store);
    extra.push(again);
    const resumed = again.resume();
    expect(await again.send('c1', work.id, 'Add the totals.')).toBe('busy');
    await resumed;
    await again.resume();
    expect(after.contexts.filter(isWork)).toHaveLength(1);
  });

  it('gives a fresh session the task with the words when the work never had one, and keeps its session', async () => {
    const harness = new FakeHarness();
    harness.startFails = isWork;
    holdWork(harness);
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Book', 'Book a table for four.');
    expect(works.get('c1', work.id)).toMatchObject({ state: 'failed', resumeId: null });

    expect(await works.send('c1', work.id, 'Try again.')).toBe('failed');
    expect(works.get('c1', work.id)?.state).toBe('failed');

    harness.startFails = null;
    expect(await works.send('c1', work.id, 'Try again.')).toBe('resumed');
    expect(harness.sent.at(-1)).toBe('Book a table for four.\n\nTry again.');
    expect(of(s, 'work-resume')).toEqual([{ type: 'work-resume', workId: work.id, resumeId: `fake-work-${work.id}` }]);
    expect(works.get('c1', work.id)?.resumeId).toBe(`fake-work-${work.id}`);
  });

  it('tells the conversation at start about work that ended without being told', async () => {
    const { s } = started();
    s.conversations.note('c1', {
      type: 'work-start',
      workId: 'aaaaaaaa',
      title: 'Book the table',
      task: 'Book a table for four.',
      resumeId: null,
    });
    s.conversations.note('c1', { type: 'work-end', workId: 'aaaaaaaa', state: 'failed', report: 'It was full.' });

    const harness = new FakeHarness();
    const conversations = new Conversations({ store: s.store, harness, mcpUrl: `http://${HOST}/mcp` });
    extra.push(conversations);
    const again = worksFor(harness, conversations, s.store);
    extra.push(again);
    await again.resume();

    const told = await waitFor(() => of(s, 'turn-start').find((event) => event.work === 'aaaaaaaa'));
    expect(told.text).toContain('failed');
    expect(told.text).toContain('It was full.');

    const later = worksFor(harness, conversations, s.store);
    extra.push(later);
    expect(later.get('c1', 'aaaaaaaa')?.reported).toBe(true);
  });

  it('passes words to running work, and starts ended work again with them', async () => {
    const harness = new FakeHarness();
    holdWork(harness);
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Plan the trip', 'Plan a trip to Kyoto.');

    expect(await works.send('c1', work.id, 'Only two nights.')).toBe('added');
    expect(harness.added).toEqual(['Only two nights.']);

    await works.stop('c1', work.id);
    expect(await works.send('c1', work.id, 'Go on, three nights.')).toBe('resumed');
    expect(of(s, 'work-resume')).toEqual([{ type: 'work-resume', workId: work.id, resumeId: `fake-work-${work.id}` }]);
    expect(harness.sent.at(-1)).toBe('Go on, three nights.');
    expect(works.get('c1', work.id)?.state).toBe('running');
    expect(await works.send('c1', '00000000', 'hello')).toBe('unknown');
    expect(await works.send('c2', work.id, 'hello')).toBe('unknown');
  });

  it('stops running work without a report', async () => {
    const harness = new FakeHarness();
    holdWork(harness);
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Sort the photos', 'Sort the photos by year.');

    expect(await works.stop('c1', work.id)).toBe('stopped');
    expect(harness.aborted).toBe(1);
    expect(of(s, 'work-end')).toEqual([{ type: 'work-end', workId: work.id, state: 'stopped', report: '' }]);
    expect(await works.stop('c1', work.id)).toBe('not-running');
    await new Promise((done) => setTimeout(done, 20));
    expect(of(s, 'turn-start').filter((event) => event.work)).toEqual([]);

    const again = worksFor(new FakeHarness(), s.conversations, s.store);
    extra.push(again);
    await again.resume();
    expect(of(s, 'turn-start').filter((event) => event.work)).toEqual([]);
  });

  it("keeps the work's card open when the conversation's turn ends, until the user answers", async () => {
    const harness = new FakeHarness();
    const work = holdWork(harness);
    const { s, works } = started(harness);
    await works.start('c1', 'Clean up', 'Delete the old builds.');

    const asked = work.context().action({
      kind: 'permission',
      question: 'Delete 3 folders?',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
    });
    const action = await waitFor(() => of(s, 'action')[0]);
    await s.conversations.send('c1', 'hi', 'k1');
    await waitFor(() => of(s, 'turn-end')[0]);
    expect(of(s, 'action-closed')).toEqual([]);

    expect(await s.conversations.answer('c1', action.actionId, 'yes')).toBe(true);
    expect(await asked).toBe('yes');
  });

  it("keeps the work's card answerable when the conversation's session starts over", async () => {
    const harness = new FakeHarness();
    const work = holdWork(harness);
    const { s, works } = started(harness);
    await s.conversations.send('c1', 'hi', 'k1');
    await works.start('c1', 'Clean up', 'Delete the old builds.');
    const asked = work
      .context()
      .action({ kind: 'permission', question: 'Delete?', options: [{ id: 'yes', label: 'Yes' }] });
    const action = await waitFor(() => of(s, 'action')[0]);

    s.conversations.refreshTools();
    await s.conversations.send('c1', 'again', 'k2');
    await waitFor(() => of(s, 'turn-end')[1]);
    expect(await s.conversations.answer('c1', action.actionId, 'yes')).toBe(true);
    expect(await asked).toBe('yes');
  });

  it("closes the work's card when the work stops, so it cannot let a step through", async () => {
    const harness = new FakeHarness();
    const work = holdWork(harness);
    const { s, works } = started(harness);
    const started_ = await works.start('c1', 'Clean up', 'Delete the old builds.');
    const asked = work
      .context()
      .action({ kind: 'permission', question: 'Delete?', options: [{ id: 'yes', label: 'Yes' }] });
    const action = await waitFor(() => of(s, 'action')[0]);

    await works.stop('c1', started_.id);
    expect(await asked).toBeNull();
    expect(await s.conversations.answer('c1', action.actionId, 'yes')).toBe(false);
    expect(
      await work.context().action({ kind: 'permission', question: 'Again?', options: [{ id: 'yes', label: 'Yes' }] }),
    ).toBeNull();
  });

  it("gives work sessions a token of their own that never reaches the conversation's tools", async () => {
    const harness = new FakeHarness();
    holdWork(harness);
    const { s, works } = started(harness);
    const work = await works.start('c1', 'Look', 'Look around.');
    const context = harness.contexts.find(isWork) as HarnessContext;

    expect(s.conversations.conversationForMcpToken(context.mcp.token)).toBeNull();
    expect(s.conversations.workForMcpToken(context.mcp.token)).toEqual({ conversationId: 'c1', workId: work.id });
    await works.stop('c1', work.id);
    expect(s.conversations.workForMcpToken(context.mcp.token)).toBeNull();
  });
});

describe('work that runs in Jarvis itself', () => {
  function answering() {
    const harness = new FakeHarness();
    harness.onSend = (context, turnId) => {
      context.emit({ type: 'text-delta', turnId, text: 'Noted.' });
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    return started(harness);
  }

  it('counts its steps against the total and tells the conversation how it ended', async () => {
    const { s, works } = answering();
    const tracked = works.track('c1', {
      kind: 'import',
      title: 'Bring notes into memory',
      task: 'Bring /notes into memory.',
      total: 3,
      stop: () => {},
    });
    tracked.step('notes/a.md');
    tracked.step('notes/b.md');
    expect(works.list('c1')).toMatchObject([
      { id: tracked.id, kind: 'import', state: 'running', steps: 2, total: 3, lastStep: 'notes/b.md' },
    ]);
    expect(await works.send('c1', tracked.id, 'faster')).toBe('no-words');

    tracked.end('done', 'Brought in 3 of 3 documents.');
    tracked.step('notes/c.md');
    expect(works.get('c1', tracked.id)).toMatchObject({
      state: 'done',
      steps: 2,
      report: 'Brought in 3 of 3 documents.',
    });
    const told = await waitFor(() => of(s, 'turn-start').find((event) => event.work === tracked.id));
    expect(told.text).toContain('Brought in 3 of 3 documents.');
  });

  it('stops by asking its owner to, and leaves daily dreaming in the list of work without a report', async () => {
    const { s, works } = answering();
    let stops = 0;
    const tracked = works.track('c1', {
      kind: 'dreaming',
      title: 'Daily dreaming',
      task: 'Dream the 2 days.',
      total: 2,
      stop: () => {
        stops++;
      },
    });
    expect(await works.stop('c1', tracked.id)).toBe('stopping');
    expect(stops).toBe(1);
    tracked.end('failed', 'It stopped at 2026-12-01.');
    expect(works.get('c1', tracked.id)).toMatchObject({ state: 'failed', reported: true });
    expect(await works.stop('c1', tracked.id)).toBe('not-running');
    await new Promise((done) => setTimeout(done, 20));
    expect(of(s, 'turn-start').filter((event) => event.work)).toEqual([]);
  });

  it('says it stopped when its owner ends it at once', async () => {
    const { works } = answering();
    const tracked = works.track('c1', {
      kind: 'import',
      title: 'Bring notes into memory',
      task: 'Bring /notes into memory.',
      total: 2,
      stop: () => tracked.end('stopped', 'Brought in 0 of 2 documents.'),
    });
    expect(await works.stop('c1', tracked.id)).toBe('stopped');
    expect(works.get('c1', tracked.id)).toMatchObject({ state: 'stopped', reported: true });
  });

  it('ends as failed after a restart, saying how far it got', async () => {
    const { s, works } = answering();
    const tracked = works.track('c1', {
      kind: 'import',
      title: 'Bring notes into memory',
      task: 'Bring /notes into memory.',
      total: 5,
      stop: () => {},
    });
    tracked.step('notes/a.md');
    await works.close();

    const after = new FakeHarness();
    const again = worksFor(after, s.conversations, s.store);
    extra.push(again);
    const before = again.get('c1', tracked.id);
    await again.resume();

    expect(after.contexts.filter(isWork)).toEqual([]);
    expect(again.get('c1', tracked.id)).toMatchObject({ state: 'failed', report: cutShort(before as Work) });
    expect(cutShort(before as Work)).toContain('1 of 5');
    const told = await waitFor(() => of(s, 'turn-start').find((event) => event.work === tracked.id));
    expect(told.text).toContain('1 of 5');
  });
});
