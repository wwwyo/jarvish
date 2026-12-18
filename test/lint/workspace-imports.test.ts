import { join } from 'node:path';

import { RuleTester } from 'oxlint/plugins-dev';
import { describe, it } from 'vitest';

import workspaceImports from '../../lint/workspace-imports.ts';

RuleTester.describe = describe;
RuleTester.it = it;

const root = join(import.meta.dirname, '../..');
const desktop = join(root, 'apps/desktop/app/App.tsx');
const server = join(root, 'apps/server/main.ts');
const shared = join(root, 'packages/shared/src/links.ts');

new RuleTester().run('workspace-imports', workspaceImports as never, {
  valid: [
    { code: 'import { saidByUser } from "@navie/shared/turn-from.ts";', filename: desktop },
    { code: 'import { saidByUser } from "@navie/shared/turn-from.ts";', filename: server },
    { code: 'import { readFileSync } from "node:fs";', filename: shared },
    { code: 'import { ledger } from "./setting-ledger.ts";', filename: server },
    { code: 'import type { LiveEvent } from "@navie/server/events.ts";', filename: desktop },
    { code: 'import { links } from "../../packages/shared/src/links.ts";', filename: join(root, 'test/links.ts') },
  ],
  invalid: [
    {
      code: 'import { saidByUser } from "@navie/server/events.ts";',
      filename: desktop,
      errors: [{ messageId: 'appUsesApp' }],
    },
    {
      code: 'import { type LiveEvent, type NavieEvent } from "@navie/server/events.ts";',
      filename: desktop,
      errors: [{ messageId: 'appUsesApp' }],
    },
    {
      code: 'import { type LiveEvent, saidByUser } from "@navie/server/events.ts";',
      filename: desktop,
      errors: [{ messageId: 'appUsesApp' }],
    },
    {
      code: 'export { ledger } from "../../server/setting-ledger.ts";',
      filename: desktop,
      errors: [{ messageId: 'appUsesApp' }],
    },
    {
      code: 'const page = await import("@navie/desktop/app/App.tsx");',
      filename: server,
      errors: [{ messageId: 'appUsesApp' }],
    },
    {
      code: 'import type { LiveEvent } from "@navie/server/events.ts";',
      filename: shared,
      errors: [{ messageId: 'packageUsesApp' }],
    },
    {
      code: 'import { ledger } from "../../../apps/server/setting-ledger.ts";',
      filename: shared,
      errors: [{ messageId: 'packageUsesApp' }],
    },
  ],
});
