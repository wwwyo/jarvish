// Updates the Jarvis.app built from this repository in one go, on the owner's Mac, with no questions asked:
//   1. git: on main with no changes to tracked files, fetch origin main and fast-forward to it; when it cannot (another
//      branch, changes, main apart from origin, no fetch), build what is checked out and say why (notPulled)
//   2. bun install --frozen-lockfile
//   3. keep a copy of the current Jarvis.app, then bun run desktop:build
//   4. quit the running Jarvis (by its bundle id) and wait until it and its wrapper are gone
//   5. open the new Jarvis.app and wait until it answers on /health as the commit just built (wrapper/build.ts); if it
//      does not, put the copy back and open that
// Nothing is discarded or merged for the owner: another branch, changes or a main that cannot fast-forward are left
// as they are and built as they are (with --if-changed they stop it before anything is touched), and a failed install
// or build leaves the running Jarvis running.
//   bun run desktop:restart               pull when it can, build, restart
//   bun run desktop:restart --no-pull     build and restart what is checked out, on any branch (nothing is pulled)
//   bun run desktop:restart --if-changed  only when main is at a commit not yet built (BUILT), and reopen only an app
//                                         that was running (for a timer such as launchd; see README.md)
//   bun run desktop:restart --detach      start the same in the background and return at once, for a caller that
//                                         quits with Jarvis (Jarvis's own tools): its output goes to LOG
// The last line it prints is `desktop:restart: <status>: <what happened>`, the exit code says the same (OUTCOMES),
// and RESULT holds it as JSON, with the commit built, so a caller that was restarted with Jarvis can read it
// afterwards and check that it is that build (wrapper/debug.ts).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isBuildOf } from '../wrapper/build.ts';

const root = join(import.meta.dirname, '..');
const target = join(root, 'src-tauri', 'target');
// The bundle id (identifier in src-tauri/tauri.conf.json), the program's name (src-tauri/Cargo.toml), where
// `tauri build` puts the app and where the copy of the one before is kept.
export const BUNDLE_ID = 'dev.wwwyo.jarvis';
export const PROGRAM = 'jarvis';
export const APP = join(target, 'release', 'bundle', 'macos', 'Jarvis.app');
export const PREVIOUS = join(target, 'release', 'bundle', 'macos-previous', 'Jarvis.app');
export const RESULT = join(target, 'desktop-restart.json');
export const LOG = join(target, 'desktop-restart.log');
// The commit the Jarvis.app in APP was last built from, so --if-changed builds again after a failed build.
export const BUILT = join(target, 'desktop-restart.built');
// The wrapper the app starts from inside its bundle (the app kills it when it quits), and where it answers.
const WRAPPER = '.app/Contents/MacOS/jarvis-wrapper';
const PORT = Number(process.env.JARVIS_PORT ?? 8790);

export const OUTCOMES = {
  // Done: the new app is up, nothing was new (--if-changed), or it was built and not opened (--if-changed, not running)
  restarted: 0,
  'up-to-date': 0,
  built: 0,
  // --detach: the run goes on in the background, and RESULT will say how it ended
  started: 0,
  // Something unexpected (the message says what)
  error: 1,
  // Nothing was touched: an unknown option, not a Mac, or (--if-changed) a checkout that could not be pulled
  refused: 2,
  // The pull, install or build failed: the running Jarvis was left running, and its Jarvis.app as it was
  failed: 3,
  // The new app is built, but the running Jarvis would not quit: it was left running, and nothing was opened
  'quit-failed': 4,
  // The new app did not come up: the previous Jarvis.app was put back and is up again
  'rolled-back': 5,
  // The new app did not come up, and neither did the previous one (or there was none to put back)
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

/** Why main was not pulled: on another branch, changes to tracked files, main apart from origin, or no fetch. */
export type NotPulled = { reason: 'branch' | 'changes' | 'apart' | 'fetch'; message: string };

// Why the checkout must not be pulled, or undefined when it may be: only main, with no changes to tracked files
// (untracked files are kept by the pull, and git refuses to overwrite one).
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

// The line a caller reads: the status, then what happened, on one line.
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

// Fast-forwards main to origin's, or answers why it did not (and then nothing in the checkout was changed).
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
    // Local commits on main that origin does not have yet: nothing to pull.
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

// Quits Jarvis and answers whether it was running when asked to quit, and whether it and its wrapper are gone
// (so a new app never picks up the old wrapper).
async function quit(): Promise<{ wasRunning: boolean; gone: boolean }> {
  const wasRunning = running(['-x', PROGRAM]);
  if (!wasRunning && !running(['-f', WRAPPER])) return { wasRunning, gone: true };
  spawnSync('osascript', ['-e', `quit app id "${BUNDLE_ID}"`], { stdio: 'inherit' });
  const gone = (await waitUntilGone(['-x', PROGRAM], 30)) && (await waitUntilGone(['-f', WRAPPER], 10));
  return { wasRunning, gone };
}

// The commit being built and why main was not pulled first, kept in RESULT, and the build the wrapper last
// answered as (wrapper/build.ts).
let building: string | undefined;
let notPulled: NotPulled | undefined;
let answered: string | null | undefined;

// Whether a wrapper answers on /health, and as the build expected when one is (a wrapper with no build, run from a
// checkout, answers as none and is taken as it is). Another build answering is not the app just opened.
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

// Opens the app and answers whether it came up: running, its wrapper answering (as `expected`, when given), and
// still running 5 s later.
async function openAndCheck(expected?: string): Promise<boolean> {
  console.log(`\n$ open ${APP}`);
  if (spawnSync('open', [APP], { stdio: 'inherit' }).status !== 0) return false;
  for (let waited = 0; waited < 60; waited++) {
    await pause(1000);
    if (running(['-x', PROGRAM]) && (await healthy(expected))) {
      await pause(5000);
      return running(['-x', PROGRAM]);
    }
  }
  return false;
}

function copyApp(from: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(dirname(to), { recursive: true });
  // ditto keeps a bundle's links, attributes and signature as they are.
  if (process.platform === 'darwin') run('ditto', [from, to], 'error');
  else cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

function putPreviousBack(): void {
  rmSync(APP, { recursive: true, force: true });
  renameSync(PREVIOUS, APP);
  // Keep a copy, so a later rollback can still find it.
  copyApp(APP, PREVIOUS);
}

async function restart(options: Options): Promise<{ status: Status; message: string }> {
  if (process.platform !== 'darwin') throw new Outcome('refused', 'Jarvis.app is built and opened only on a Mac');
  rmSync(RESULT, { force: true });
  if (options.pull) {
    notPulled = pull();
    // A timer builds only main as origin has it; asked by the owner or Jarvis, what is checked out is built.
    if (notPulled && options.ifChanged) throw new Outcome('refused', `${notPulled.message}, so nothing was pulled`);
    if (notPulled) console.log(`\nmain was not pulled (${notPulled.message}): building what is checked out`);
  }
  const head = git('rev-parse', 'HEAD');
  const commit = git('rev-parse', '--short', 'HEAD');
  building = head;
  const wasRunning = running(['-x', PROGRAM]);
  // Only once this commit was built: a pull whose build failed is built again on the next run.
  if (options.ifChanged && builtFrom() === head && existsSync(APP)) {
    return { status: 'up-to-date', message: `${commit} is already built: Jarvis was left as it is` };
  }
  const hadPrevious = existsSync(APP);
  if (hadPrevious) copyApp(APP, PREVIOUS);
  try {
    run('bun', ['install', '--frozen-lockfile']);
    run('bun', ['run', 'desktop:build']);
    if (!existsSync(APP)) throw new Outcome('failed', `the build made no ${APP}`);
    // Kept even if the new app does not come up, so a timer does not try the same commit again and again.
    writeFileSync(BUILT, `${head}\n`);
  } catch (error) {
    // tauri build may have left half a bundle where the running app came from: put the copy back.
    if (hadPrevious) putPreviousBack();
    throw error instanceof Outcome ? new Outcome(error.status, `${error.message}: Jarvis was left as it was`) : error;
  }
  // Jarvis may have been opened while it was building: quit() says whether it was running, and then it is reopened too.
  const quitting = await quit();
  if (!quitting.gone) {
    throw new Outcome(
      'quit-failed',
      `${commit} is built, but Jarvis did not quit within 30 s (a dialog may be open, or bun run desktop is running): it was left running and nothing was opened`,
    );
  }
  if (options.ifChanged && !wasRunning && !quitting.wasRunning) {
    return { status: 'built', message: `${commit} is built; Jarvis was not running, so it was not opened` };
  }
  if (await openAndCheck(head)) {
    const as = notPulled ? `, built as checked out (${notPulled.message})` : '';
    return { status: 'restarted', message: `Jarvis ${commit} is up${as}` };
  }
  // Up, but as another build: something else answers on the port, or the bundle was not the new one.
  const other = answered ? ` (127.0.0.1:${PORT} answered as ${answered})` : '';
  if (!hadPrevious)
    throw new Outcome('down', `Jarvis ${commit} did not come up${other}, and there was no previous app to put back`);
  console.log('\nthe new Jarvis did not come up: putting the previous one back');
  if (!(await quit()).gone)
    throw new Outcome('down', `Jarvis ${commit} did not come up, and it would not quit to be replaced`);
  putPreviousBack();
  if (await openAndCheck()) {
    throw new Outcome(
      'rolled-back',
      `Jarvis ${commit} did not come up${other}, so the previous Jarvis.app was put back and is up`,
    );
  }
  throw new Outcome('down', `Jarvis ${commit} did not come up, and neither did the previous one after it was put back`);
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
  } catch {
    // The line and the exit code still say it.
  }
  process.exit(OUTCOMES[status]);
}

// Starts this script again on its own, out of the caller's session, and returns at once.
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
