import { describe, expect, it } from 'vitest';

import { messagesFor } from '../../app/i18n/index.ts';
import { failedSince, restartProblem } from '../../app/SettingsDebug.tsx';

describe("the Debug section's restart", () => {
  const asked = '2026-12-05T10:00:00.000Z';

  it('shows only how its own restart ended, and nothing when the new Jarvis came up', () => {
    expect(failedSince(null, asked)).toBeNull();
    expect(failedSince({ status: 'failed', at: '2026-12-05T09:59:00.000Z' }, asked)).toBeNull();
    expect(failedSince({ status: 'restarted', at: '2026-12-05T10:03:00.000Z' }, asked)).toBeNull();
    expect(failedSince({ status: 'refused', at: '2026-12-05T10:00:01.000Z' }, asked)).toBe('refused');
  });

  it('says a refusal or an end in the language picked', () => {
    const en = messagesFor('en');
    const ja = messagesFor('ja');
    expect(restartProblem(en, 'not-jarvish')).toBe(en.debugRepoProblem('not-jarvish'));
    expect(restartProblem(en, 'failed')).toBe('The build failed. Jarvis kept running.');
    expect(restartProblem(ja, 'rolled-back')).toBe('新しい版が起動せず、前の Jarvis に戻しました。');
    expect(restartProblem(ja, 'down')).toBe('再起動できませんでした。');
  });
});
