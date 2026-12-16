import { afterEach, describe, expect, it } from 'vitest';

import { Conversations } from '../../wrapper/conversations.ts';
import type { JarvisEvent } from '../../wrapper/events.ts';
import type { Work } from '../../wrapper/work.ts';
import { cutShort, Works } from '../../wrapper/work.ts';
import { eventsOf, FakeHarness, HOST, type Setup, setup, waitFor, worksFor } from './helpers.ts';

let current: Setup | null = null;
const extra: { close(): Promise<void> | void }[] = [];
afterEach(async () => {
  for (const it of extra.splice(0)) await it.close();
  await current?.cleanup();
  current = null;
});

function started(harness = new FakeHarness()) {
  current = setup(harness, { works: true });
  return { s: current, harness, works: current.works as Works };
}

function of<T extends JarvisEvent['type']>(s: Setup, type: T) {
  return eventsOf(s.store, 'c1').filter((event): event is Extract<JarvisEvent, { type: T }> => event.type === type);
}

describe('work kept from before', () => {
  it('tells the conversation at start about work that ended without being told', async () => {
    const { s } = started();
    s.conversations.note('c1', {
      type: 'work-start',
      workId: 'aaaaaaaa',
      title: 'Bring notes',
      task: 'Bring /notes.',
      kind: 'import',
    });
    s.conversations.note('c1', {
      type: 'work-end',
      workId: 'aaaaaaaa',
      state: 'failed',
      report: 'The folder was gone.',
    });

    const harness = new FakeHarness();
    const conversations = new Conversations({ store: s.store, harness, mcpUrl: `http://${HOST}/mcp` });
    extra.push(conversations);
    const again = worksFor(conversations, s.store);
    extra.push(again);
    await again.resume();

    const told = await waitFor(() => of(s, 'turn-start').find((event) => event.work === 'aaaaaaaa'));
    expect(told.text).toContain('The folder was gone.');
  });

  it('leaves out work sessions and scheduled runs kept by an older Jarvis, without taking any up', async () => {
    const { s } = started();
    const old = [
      { type: 'work-start', workId: 'bbbbbbbb', title: 'Fix the tests', task: 'Fix them.', resumeId: 'r1' },
      { type: 'work-resume', workId: 'bbbbbbbb', resumeId: 'r2' },
      { type: 'work-step', workId: 'bbbbbbbb', label: 'Running the tests' },
      {
        type: 'work-start',
        workId: 'cccccccc',
        title: 'Morning news',
        task: 'Read the news.',
        kind: 'session',
        schedule: 's1',
      },
      { type: 'work-end', workId: 'cccccccc', state: 'done', report: 'Nothing new.' },
    ];
    for (const event of old) s.store.append('c1', event as never);

    const harness = new FakeHarness();
    const conversations = new Conversations({ store: s.store, harness, mcpUrl: `http://${HOST}/mcp` });
    extra.push(conversations);
    const again = worksFor(conversations, s.store);
    extra.push(again);
    await again.resume();

    expect(again.list('c1')).toEqual([]);
    expect(harness.contexts).toEqual([]);
    expect(eventsOf(s.store, 'c1').map((event) => event.type)).toEqual(old.map((event) => event.type));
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
    expect(works.stop('c1', tracked.id)).toBe('stopping');
    expect(stops).toBe(1);
    tracked.end('failed', 'It stopped at 2026-12-01.');
    expect(works.get('c1', tracked.id)).toMatchObject({ state: 'failed', reported: true });
    expect(works.stop('c1', tracked.id)).toBe('not-running');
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
    expect(works.stop('c1', tracked.id)).toBe('stopped');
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
    works.close();

    const again = worksFor(s.conversations, s.store);
    extra.push(again);
    const before = again.get('c1', tracked.id);
    await again.resume();

    expect(again.get('c1', tracked.id)).toMatchObject({ state: 'failed', report: cutShort(before as Work) });
    expect(cutShort(before as Work)).toContain('1 of 5');
    const told = await waitFor(() => of(s, 'turn-start').find((event) => event.work === tracked.id));
    expect(told.text).toContain('1 of 5');
  });
});
