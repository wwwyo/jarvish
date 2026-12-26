import { expect, it } from 'vitest';

import workspaceImports from '../../lint/workspace-imports.ts';
import { codeProblems } from './lint.ts';

const { appUsesApp, packageUsesApp } = workspaceImports.meta.messages;
const desktop = 'apps/desktop/app/App.tsx';
const server = 'apps/server/main.ts';
const shared = 'packages/shared/src/links.ts';

it.each([
  ['import { saidByUser } from "@navie/shared/turn-from.ts";', desktop],
  ['import { saidByUser } from "@navie/shared/turn-from.ts";', server],
  ['import { readFileSync } from "node:fs";', shared],
  ['import { ledger } from "./setting-ledger.ts";', server],
  ['import type { LiveEvent } from "@navie/server/events.ts";', desktop],
  ['import { links } from "../../packages/shared/src/links.ts";', 'test/links.ts'],
])('allows %s in %s', (code, filename) => {
  expect(codeProblems(code, filename)).toEqual([]);
});

it.each([
  ['import { saidByUser } from "@navie/server/events.ts";', desktop, appUsesApp],
  ['import { type LiveEvent, type NavieEvent } from "@navie/server/events.ts";', desktop, appUsesApp],
  ['import { type LiveEvent, saidByUser } from "@navie/server/events.ts";', desktop, appUsesApp],
  ['export { ledger } from "../../server/setting-ledger.ts";', desktop, appUsesApp],
  ['const page = await import("@navie/desktop/app/App.tsx");', server, appUsesApp],
  ['import type { LiveEvent } from "@navie/server/events.ts";', shared, packageUsesApp],
  ['import { ledger } from "../../../apps/server/setting-ledger.ts";', shared, packageUsesApp],
])('refuses %s in %s', (code, filename, message) => {
  expect(codeProblems(code, filename)).toEqual([message]);
});
