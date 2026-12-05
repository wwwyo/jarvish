import { describe, expect, it } from 'vitest';

import { messagesFor, named } from '../../app/i18n/index.ts';
import { restartEnd, restartProblem } from '../../app/SettingsDebug.tsx';

describe("the Debug section's restart", () => {
  const asked = '2026-12-05T10:00:00.000Z';

  it('shows how its own restart ended, nothing when the new Jarvis came up, and an end it never heard of', () => {
    expect(restartEnd({ status: 'restarted', at: '2026-12-05T10:03:00.000Z' }, asked)).toBeNull();
    expect(restartEnd({ status: 'up-to-date', at: '2026-12-05T10:00:01.000Z' }, asked)).toBeNull();
    expect(restartEnd({ status: 'rolled-back', at: '2026-12-05T10:04:00.000Z' }, asked)).toBe('rolled-back');
    expect(restartEnd({ status: 'failed', at: '2026-12-05T09:59:00.000Z' }, asked)).toBe('no-end');
    expect(restartEnd(null, asked)).toBe('no-end');
  });

  it('says a refusal or an end in the language picked, whatever the assistant is called', () => {
    const en = messagesFor('en');
    const ja = messagesFor('ja');
    expect(restartProblem(en, 'not-jarvish')).toBe(en.debugRepoProblem('not-jarvish'));
    expect(restartProblem(en, 'failed')).toBe('Pulling, installing or building failed. Jarvis kept running.');
    expect(restartProblem(ja, 'rolled-back')).toBe('新しい版が起動せず、前の Jarvis に戻しました。');
    expect(restartProblem(ja, 'down')).toBe('再起動できませんでした。');
    const nova = named(en, 'Nova');
    expect(restartProblem(nova, 'failed')).toBe('Pulling, installing or building failed. Nova kept running.');
    expect(restartProblem(nova, 'rolled-back')).toBe('The new build did not start. The previous Nova is back.');
    expect(nova.debugRepoProblem('not-jarvish')).toBe('That folder is not a jarvish checkout.');
    expect(named(ja, 'ノヴァ').modelUnavailable('needs-macos-26')).toBe(ja.modelUnavailable('needs-macos-26'));
  });
});
