import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isBuildOf } from '../apps/server/build.ts';
import { APP_ID, APP_NAME, DEFAULT_PORT } from '../packages/shared/src/desktop.ts';

const root = join(import.meta.dirname, '..');
const target = join(root, 'apps', 'desktop', 'src-tauri', 'target');
export const BUNDLE_ID = APP_ID;
export const PROGRAM = 'navie';
export const APP = join(target, 'release', 'bundle', 'macos', `${APP_NAME}.app`);
export const PREVIOUS = join(target, 'release', 'bundle', 'macos-previous', `${APP_NAME}.app`);
export const RESULT = join(target, 'desktop-restart.json');
export const LOG = join(target, 'desktop-restart.log');
export const BUILT = join(target, 'desktop-restart.built');
const WRAPPER = '.app/Contents/MacOS/navie-server';
const EARLIER = [
  {
    name: 'Meow',
    program: 'meow',
    wrapper: '.app/Contents/MacOS/meow-server',
    app: join(target, 'release', 'bundle', 'macos', 'Meow.app'),
  },
  {
    name: 'Jarvis',
    program: 'jarvis',
    wrapper: '.app/Contents/MacOS/jarvis-wrapper',
    app: join(root, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Jarvis.app'),
  },
] as const;
const PORT = Number(process.env.NAVIE_PORT ?? DEFAULT_PORT);

export const OUTCOMES = {
  restarted: 0,
  'up-to-date': 0,
  built: 0,
  started: 0,
  error: 1,
  refused: 2,
  failed: 3,
  'quit-failed': 4,
  'rolled-back': 5,
  down: 6,
} as const;
export type Status = keyof typeof OUTCOMES;

export class Outcome extends Error {
  readonly status: Status;
  constructor(status: Status, message: string) {
    super(message);
    this.status = status;
  }
}

export type Options = { pull: boolean; ifChanged: boolean; detach: boolean };

export function parseArgs(args: readonly string[]): Options {
  const options: Options = { pull: true, ifChanged: false, detach: false };
  for (const arg of args) {
    if (arg === '--no-pull') options.pull = false;
    else if (arg === '--if-changed') options.ifChanged = true;
    else if (arg === '--detach') options.detach = true;
    else throw new Outcome('refused', `unknown option: ${arg} (use --no-pull, --if-changed or --detach)`);
  }
  if (!options.pull && options.ifChanged) {
    throw new Outcome('refused', '--if-changed needs the pull: leave out --no-pull');
  }
  return options;
}

export type Checkout = { branch: string; changes: string };

export type NotPulled = { reason: 'branch' | 'changes' | 'apart' | 'fetch'; message: string };

export function refusePull(checkout: Checkout): NotPulled | undefined {
  if (checkout.branch !== 'main') {
    return { reason: 'branch', message: `the checkout is on ${checkout.branch}, not main` };
  }
  if (checkout.changes.trim() !== '') {
    return {
      reason: 'changes',
      message: `the checkout has changes that are not committed: ${checkout.changes.trim().split('\n').join(', ')}`,
    };
  }
  return undefined;
}

export function summary(status: Status, message: string): string {
  return `desktop:restart: ${status}: ${message.replaceAll('\n', ' ')}`;
}

function capture(command: string, args: readonly string[]): { ok: boolean; out: string } {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() };
}

function run(command: string, args: readonly string[], failed: Status = 'failed'): void {
  console.log(`\n$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Outcome(failed, `${command} ${args.join(' ')} failed`);
}

function git(...args: string[]): string {
  const result = capture('git', args);
  if (!result.ok) throw new Outcome('failed', `git ${args.join(' ')} failed`);
  return result.out;
}

function pull(): NotPulled | undefined {
  const refused = refusePull({
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    changes: git('status', '--porcelain', '--untracked-files=no'),
  });
  if (refused) return refused;
  console.log('\n$ git fetch origin main');
  if (spawnSync('git', ['fetch', 'origin', 'main'], { cwd: root, stdio: 'inherit' }).status !== 0) {
    return { reason: 'fetch', message: 'git fetch origin main failed' };
  }
  if (git('rev-parse', 'HEAD') === git('rev-parse', 'FETCH_HEAD')) return undefined;
  if (!capture('git', ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD']).ok) {
    if (capture('git', ['merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD']).ok) return undefined;
    return { reason: 'apart', message: 'main and origin/main have gone apart: merge or rebase them yourself' };
  }
  run('git', ['merge', '--ff-only', 'FETCH_HEAD']);
  return undefined;
}

function builtFrom(): string | undefined {
  try {
    return readFileSync(BUILT, 'utf8').trim();
  } catch {
    return undefined;
  }
}

function running(pattern: string[]): boolean {
  return spawnSync('pgrep', pattern).status === 0;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntilGone(pattern: string[], seconds: number): Promise<boolean> {
  for (let waited = 0; waited < seconds * 2; waited++) {
    if (!running(pattern)) return true;
    await pause(500);
  }
  return !running(pattern);
}

async function quit(): Promise<{ wasRunning: boolean; gone: boolean }> {
  const programs = [PROGRAM, ...EARLIER.map((app) => app.program)].map((name) => ['-x', name]);
  const wrappers = [WRAPPER, ...EARLIER.map((app) => app.wrapper)].map((path) => ['-f', path]);
  const wasRunning = programs.some(running);
  if (!wasRunning && !wrappers.some(running)) return { wasRunning, gone: true };
  spawnSync('osascript', ['-e', `quit app id "${BUNDLE_ID}"`], { stdio: 'inherit' });
  let gone = true;
  for (const pattern of programs) gone = (await waitUntilGone(pattern, 30)) && gone;
  for (const pattern of wrappers) gone = (await waitUntilGone(pattern, 10)) && gone;
  return { wasRunning, gone };
}

let building: string | undefined;
let notPulled: NotPulled | undefined;
let answered: string | null | undefined;

export function answersAs(body: unknown, expected?: string): boolean {
  if (!expected) return true;
  const build = body && typeof body === 'object' ? (body as { build?: unknown }).build : undefined;
  return typeof build !== 'string' || isBuildOf(build, expected);
}

async function healthy(expected?: string): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return false;
    const body: unknown = await response.json().catch(() => null);
    const build = body && typeof body === 'object' ? (body as { build?: unknown }).build : undefined;
    answered = typeof build === 'string' ? build : null;
    return answersAs(body, expected);
  } catch {
    return false;
  }
}

async function openAndCheck(expected?: string, app = APP, program = PROGRAM): Promise<boolean> {
  console.log(`\n$ open ${app}`);
  if (spawnSync('open', [app], { stdio: 'inherit' }).status !== 0) return false;
  for (let waited = 0; waited < 60; waited++) {
    await pause(1000);
    if (running(['-x', program]) && (await healthy(expected))) {
      await pause(5000);
      return running(['-x', program]);
    }
  }
  return false;
}

function copyApp(from: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(dirname(to), { recursive: true });
  // oxlint-disable-next-line jarvish/no-comments
  // ditto keeps a bundle's links, attributes and signature as they are.
  if (process.platform === 'darwin') run('ditto', [from, to], 'error');
  else cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

function putPreviousBack(): void {
  rmSync(APP, { recursive: true, force: true });
  renameSync(PREVIOUS, APP);
  copyApp(APP, PREVIOUS);
}

async function restart(options: Options): Promise<{ status: Status; message: string }> {
  if (process.platform !== 'darwin') throw new Outcome('refused', 'Navie.app is built and opened only on a Mac');
  rmSync(RESULT, { force: true });
  if (options.pull) {
    notPulled = pull();
    if (notPulled && options.ifChanged) throw new Outcome('refused', `${notPulled.message}, so nothing was pulled`);
    if (notPulled) console.log(`\nmain was not pulled (${notPulled.message}): building what is checked out`);
  }
  const head = git('rev-parse', 'HEAD');
  const commit = git('rev-parse', '--short', 'HEAD');
  building = head;
  const wasRunning = [PROGRAM, ...EARLIER.map((app) => app.program)].some((name) => running(['-x', name]));
  if (options.ifChanged && builtFrom() === head && existsSync(APP)) {
    return { status: 'up-to-date', message: `${commit} is already built: Navie was left as it is` };
  }
  const hadPrevious = existsSync(APP);
  if (hadPrevious) copyApp(APP, PREVIOUS);
  try {
    run('bun', ['install', '--frozen-lockfile']);
    run('bun', ['run', 'desktop:build']);
    if (!existsSync(APP)) throw new Outcome('failed', `the build made no ${APP}`);
    writeFileSync(BUILT, `${head}\n`);
  } catch (error) {
    if (hadPrevious) putPreviousBack();
    throw error instanceof Outcome ? new Outcome(error.status, `${error.message}: Navie was left as it was`) : error;
  }
  const quitting = await quit();
  if (!quitting.gone) {
    throw new Outcome(
      'quit-failed',
      `${commit} is built, but Navie did not quit within 30 s (a dialog may be open, or bun run desktop is running): it was left running and nothing was opened`,
    );
  }
  if (options.ifChanged && !wasRunning && !quitting.wasRunning) {
    return { status: 'built', message: `${commit} is built; Navie was not running, so it was not opened` };
  }
  if (await openAndCheck(head)) {
    const as = notPulled ? `, built as checked out (${notPulled.message})` : '';
    return { status: 'restarted', message: `Navie ${commit} is up${as}` };
  }
  const other = answered ? ` (127.0.0.1:${PORT} answered as ${answered})` : '';
  const earlier = EARLIER.find((app) => existsSync(app.app));
  if (!hadPrevious && earlier) return openEarlierAgain(earlier, commit, other);
  if (!hadPrevious)
    throw new Outcome('down', `Navie ${commit} did not come up${other}, and there was no previous app to put back`);
  console.log('\nthe new Navie did not come up: putting the previous one back');
  if (!(await quit()).gone)
    throw new Outcome('down', `Navie ${commit} did not come up, and it would not quit to be replaced`);
  putPreviousBack();
  if (await openAndCheck()) {
    throw new Outcome(
      'rolled-back',
      `Navie ${commit} did not come up${other}, so the previous Navie.app was put back and is up`,
    );
  }
  throw new Outcome('down', `Navie ${commit} did not come up, and neither did the previous one after it was put back`);
}

async function openEarlierAgain(earlier: (typeof EARLIER)[number], commit: string, other: string): Promise<never> {
  console.log(`\nthe new Navie did not come up: opening ${earlier.name}.app from before the move again`);
  if (!(await quit()).gone)
    throw new Outcome('down', `Navie ${commit} did not come up, and it would not quit to be replaced`);
  if (await openAndCheck(undefined, earlier.app, earlier.program)) {
    throw new Outcome(
      'rolled-back',
      `Navie ${commit} did not come up${other}, so ${earlier.name}.app from before the move is up again`,
    );
  }
  throw new Outcome(
    'down',
    `Navie ${commit} did not come up, and neither did ${earlier.name}.app from before the move`,
  );
}

function finish(status: Status, message: string): never {
  const line = summary(status, message);
  (OUTCOMES[status] === 0 ? console.log : console.error)(`\n${line}`);
  try {
    mkdirSync(target, { recursive: true });
    writeFileSync(
      RESULT,
      `${JSON.stringify(
        {
          status,
          code: OUTCOMES[status],
          message,
          ...(building ? { commit: building } : {}),
          ...(notPulled ? { notPulled: notPulled.reason } : {}),
          at: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
  } catch {}
  process.exit(OUTCOMES[status]);
}

function detach(args: readonly string[]): never {
  mkdirSync(target, { recursive: true });
  rmSync(RESULT, { force: true });
  const log = openSync(LOG, 'w');
  const child = spawn(process.execPath, [import.meta.filename, ...args.filter((arg) => arg !== '--detach')], {
    cwd: root,
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  console.log(
    summary(
      'started',
      `started in the background (pid ${child.pid}): its output goes to ${LOG}, its result to ${RESULT}`,
    ),
  );
  process.exit(0);
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const options = parseArgs(args);
    if (options.detach) detach(args);
    const { status, message } = await restart(options);
    finish(status, message);
  } catch (error) {
    if (error instanceof Outcome) finish(error.status, error.message);
    finish('error', error instanceof Error ? error.message : String(error));
  }
}
