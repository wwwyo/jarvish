import { describe, expect, it } from 'vitest';

import { foldWork, RECENT_STEPS, type Work } from '../../src/work.ts';
import {
  debugWorks,
  HIDDEN,
  hideSecrets,
  MAX_DEBUG_WORKS,
  MAX_REPORT_SHOWN,
  MAX_TASK_SHOWN,
  secretValues,
} from '../../wrapper/debug-works.ts';

function work(id: string, change: Partial<Work> = {}): Work {
  return {
    id,
    title: 'Run the tests',
    task: 'Run every test.',
    kind: 'session',
    state: 'running',
    resumeId: null,
    steps: 0,
    total: null,
    lastStep: null,
    recentSteps: [],
    startedAt: '2026-12-07T10:00:00.000Z',
    endedAt: null,
    report: '',
    ends: 0,
    reported: false,
    schedule: null,
    ...change,
  };
}

describe('hiding secret values from the debug view', () => {
  it.each([
    ['curl -H "Authorization: Bearer abcdefgh12345678" https://api.example.com', 'abcdefgh12345678'],
    ['GITHUB_TOKEN=ghx-not-a-prefix-but-named bun run deploy', 'ghx-not-a-prefix-but-named'],
    ['export OPENAI_API_KEY="sk-proj-0123456789abcdefABCDEF"', 'sk-proj-0123456789abcdefABCDEF'],
    ['{"client_secret": "s3cr3t-value-here"}', 's3cr3t-value-here'],
    ['https://example.com/hook?access_token=tok3n&page=2', 'tok3n'],
    ['vercel deploy --token abcd1234efgh', 'abcd1234efgh'],
    ['mysql --password=hunter2hunter2', 'hunter2hunter2'],
    ['git clone https://me:p4ssw0rdvalue@github.com/x/y.git', 'p4ssw0rdvalue'],
    ['the key is ghp_0123456789abcdefghijABCDEFGHIJ', 'ghp_0123456789abcdefghijABCDEFGHIJ'],
    ['slack xoxb-1234567890-abcdefghij', 'xoxb-1234567890-abcdefghij'],
    ['aws AKIAABCDEFGHIJKLMNOP done', 'AKIAABCDEFGHIJKLMNOP'],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N', 'dozjgNryP4J3jVmNHl0w5N'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n-----END OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1'],
  ])('hides the value in %j', (text, secret) => {
    const hidden = hideSecrets(text);
    expect(hidden).not.toContain(secret);
    expect(hidden).toContain(HIDDEN);
  });

  it.each([
    ['mysql -uroot -phunter2secret fudoki', `mysql -uroot -p${HIDDEN} fudoki`],
    ['mysqldump -u root -pS3cret! db > out.sql', `mysqldump -u root -p${HIDDEN} db > out.sql`],
    ['curl -u me:hunter2secret https://example.com', `curl -u me:${HIDDEN} https://example.com`],
    ['http --user=me:pass example.com', `http --user=me:${HIDDEN} example.com`],
    ['STRIPE=sk_live_abcdef0123456789 and rk_test_abcdef0123456789', `STRIPE=${HIDDEN} and ${HIDDEN}`],
    ['find . -path ./x -print; ssh -p2222 host', 'find . -path ./x -print; ssh -p2222 host'],
    ['./run --no-secret-check build', './run --no-secret-check build'],
  ])('hides only the value in %j', (text, shown) => {
    expect(hideSecrets(text)).toBe(shown);
  });

  it('hides a value Jarvis runs with wherever it shows up, and leaves ordinary words alone', () => {
    expect(hideSecrets('pasted plain-looking-value into the form', ['plain-looking-value'])).toBe(
      `pasted ${HIDDEN} into the form`,
    );
    const ordinary = 'Read notes/a.md, author: Alice, ran `bun run test` in 1f3a9c2e; 12 of 12 pass.';
    expect(hideSecrets(ordinary)).toBe(ordinary);
  });

  it('takes from the environment only long values of variables named like secrets', () => {
    expect(
      secretValues({ CLAUDE_CODE_OAUTH_TOKEN: 'long-token-value', API_KEY: 'short', HOME: '/Users/someone' }),
    ).toEqual(['long-token-value']);
  });
});

describe('the work the debug view lists', () => {
  it('shows every work newest first, with its task, last steps and report, secrets hidden and long text cut', () => {
    const listed = debugWorks(
      [
        work('00000001', { state: 'done', report: `Deployed with TOKEN=abc123def456. ${'x'.repeat(2_000)}` }),
        work('00000002', {
          startedAt: '2026-12-07T11:00:00.000Z',
          task: `Use --token abcd1234efgh. ${'y'.repeat(2_000)}`,
          steps: 2,
          recentSteps: ['Running `curl -H "Authorization: Bearer abcdefgh12345678"`', 'Reading the answer'],
        }),
      ],
      [],
    );
    expect(listed.map((it) => it.id)).toEqual(['00000002', '00000001']);
    expect(listed[0]).toMatchObject({ state: 'running', steps: 2, kind: 'session', total: null });
    expect(listed[0]?.recentSteps).toEqual([
      `Running \`curl -H "Authorization: ${HIDDEN} ${HIDDEN}"\``,
      'Reading the answer',
    ]);
    expect(listed[0]?.task.startsWith(`Use --token ${HIDDEN}.`)).toBe(true);
    expect(listed[0]?.task.length).toBeLessThanOrEqual(MAX_TASK_SHOWN + 1);
    expect(listed[1]?.report.startsWith(`Deployed with TOKEN=${HIDDEN}.`)).toBe(true);
    expect(listed[1]?.report.length).toBeLessThanOrEqual(MAX_REPORT_SHOWN + 1);
    expect(Object.keys(listed[0] ?? {})).not.toContain('resumeId');
  });

  it('lists at most the newest works it can show', () => {
    const many = Array.from({ length: MAX_DEBUG_WORKS + 5 }, (_, i) =>
      work(i.toString(16).padStart(8, '0'), { startedAt: new Date(Date.UTC(2026, 11, 7, 0, i)).toISOString() }),
    );
    const listed = debugWorks(many);
    expect(listed).toHaveLength(MAX_DEBUG_WORKS);
    expect(listed[0]?.id).toBe((MAX_DEBUG_WORKS + 4).toString(16).padStart(8, '0'));
  });

  it('keeps the last few steps of a work as it folds them', () => {
    const works = new Map<string, Work>();
    foldWork(works, { type: 'work-start', workId: 'aaaaaaaa', title: 'T', task: 'Do it.', resumeId: null });
    for (let i = 1; i <= RECENT_STEPS + 2; i += 1)
      foldWork(works, { type: 'work-step', workId: 'aaaaaaaa', label: `step ${i}` });
    expect(works.get('aaaaaaaa')).toMatchObject({
      steps: RECENT_STEPS + 2,
      lastStep: `step ${RECENT_STEPS + 2}`,
      recentSteps: Array.from({ length: RECENT_STEPS }, (_, i) => `step ${i + 3}`),
    });
  });
});
