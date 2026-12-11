import { RuleTester } from 'oxlint/plugins-dev';
import { describe, it } from 'vitest';

import localStorage from '../../lint/local-storage.ts';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester().run('local-storage', localStorage as never, {
  valid: [
    { code: 'export const kept = localStorage.getItem("jarvis-muted");', filename: '/repo/app/storage.ts' },
    { code: 'window.addEventListener("storage", () => {});', filename: '/repo/app/Settings.tsx' },
  ],
  invalid: [
    {
      code: 'localStorage.setItem("jarvis-muted", "yes");',
      filename: '/repo/app/use-voice.ts',
      errors: [{ messageId: 'elsewhere' }],
    },
    {
      code: 'const kept = globalThis.localStorage;',
      filename: '/repo/app/i18n/index.ts',
      errors: [{ messageId: 'elsewhere' }],
    },
  ],
});
