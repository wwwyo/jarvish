// Updates the Jarvis.app built from this repository in one go, on the owner's Mac:
//   1. git: on main with no changes to tracked files, fetch origin main and fast-forward to it
//   2. bun install --frozen-lockfile
//   3. bun run desktop:build (Jarvis.app in src-tauri/target/release/bundle/macos/)
//   4. quit the running Jarvis (by its bundle id) and wait until it and its wrapper are gone
//   5. open the new Jarvis.app
// It stops with the reason, and leaves the checkout and the running app as they are, when the checkout is on another
// branch, has changes, or cannot fast-forward; a failed install or build leaves the running app running.
//   bun run desktop:restart               pull, build, restart
//   bun run desktop:restart --no-pull     build and restart what is checked out, on any branch (nothing is pulled)
//   bun run desktop:restart --if-changed  only when the pull brought something new, and reopen only an app that was
//                                         running (for a timer such as launchd; see README.md)
//   --keep-previous                       copy the app as it is before the build, and put it back when the new one
//                                         does not come up (its wrapper does not answer within 90 s)
//   --report FILE                         write how far it got to FILE, as JSON (Jarvis's debug_restart reads it)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
// The bundle id (identifier in src-tauri/tauri.conf.json), the program's name (src-tauri/Cargo.toml) and where
// `tauri build` puts the app.
export const BUNDLE_ID = 'dev.wwwyo.jarvis';
export const PROGRAM = 'jarvis';
export const APP = join(root, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Jarvis.app');
// Where --keep-previous keeps the app as it was before the build: in target/, which git ignores, and out of the
// bundle folder that `tauri build` makes afresh.
export const PREVIOUS = join(root, 'src-tauri', 'target', 'jarvis-previous', 'Jarvis.app');
// How long a new app has to answer on the wrapper's /health before it counts as not come up.
const COME_UP_SECONDS = 90;
// The wrapper the app starts from inside its bundle; the app kills it when it quits.
const WRAPPER = '.app/Contents/MacOS/jarvis-wrapper';

export type Options = { pull: boolean; ifChanged: boolean; keepPrevious: boolean; report?: string };

export function parseArgs(args: readonly string[]): Options {
  const options: Options = { pull: true, ifChanged: false, keepPrevious: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--no-pull') options.pull = false;
    else if (arg === '--if-changed') options.ifChanged = true;
    else if (arg === '--keep-previous') options.keepPrevious = true;
    else if (arg === '--report') {
      const file = args[++i];
      if (!file || file.startsWith('--')) throw new Error('--report needs a file');
      options.report = file;
    } else throw new Error(`unknown option: ${arg} (use --no-pull, --if-changed, --keep-previous or --report FILE)`);
  }
  if (!options.pull && options.ifChanged) throw new Error('--if-changed needs the pull: leave out --no-pull');
  return options;
}

/**
 * How far a restart got, as --report writes it: building (pulled, now installing and building), restarting (built,
 * now quitting the old app and opening the new one), done (the new one answers), build-failed (the install or the
 * build failed; the running app was left running), rolled-back (the new one did not come up, so the previous one
 * was put back and answers), failed (stopped for another reason, said in message).
 */
export type RestartState = 'building' | 'restarting' | 'done' | 'build-failed' | 'rolled-back' | 'failed';

/** The report with the new state: whatever else the file held (who asked for the restart) is kept. */
export function nextReport(kept: unknown, state: RestartState, message?: string, at = new Date()): object {
  const base = kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, unknown>) : {};
  const { message: _old, reported: _reported, ...rest } = base;
  return { ...rest, state, at: at.toISOString(), ...(message ? { message } : {}) };
}

function report(options: Options, state: RestartState, message?: string): void {
  if (!options.report) return;
  let kept: unknown = null;
  try {
    kept = JSON.parse(readFileSync(options.report, 'utf8'));
  } catch {
    // No report yet, or one that cannot be read: a new one.
  }
  writeFileSync(options.report, `${JSON.stringify(nextReport(kept, state, message), null, 2)}\n`, { mode: 0o600 });
}

export type Checkout = { branch: string; changes: string };

// Why the checkout must not be pulled, or undefined when it may be: only main, with no changes to tracked files
// (untracked files are kept by the pull, and git refuses to overwrite one).
export function refusePull(checkout: Checkout): string | undefined {
  if (checkout.branch !== 'main') {
    return `the checkout is on ${checkout.branch}, not main: switch to main yourself, or build it as it is with --no-pull`;
  }
  if (checkout.changes.trim() !== '') {
    return `the checkout has changes that are not committed, so nothing was pulled:\n${checkout.changes.trimEnd()}`;
  }
  return undefined;
}

class Stop extends Error {
  /** What --report writes for it; build-failed means the running app was left as it is. */
  readonly state: RestartState;

  constructor(message: string, state: RestartState = 'failed') {
    super(message);
    this.state = state;
  }
}

function capture(command: string, args: readonly string[]): { ok: boolean; out: string } {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() };
}

function run(command: string, args: readonly string[], state: RestartState = 'failed'): void {
  console.log(`\n$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Stop(`${command} ${args.join(' ')} failed`, state);
}

function git(...args: string[]): string {
  const result = capture('git', args);
  if (!result.ok) throw new Stop(`git ${args.join(' ')} failed`);
  return result.out;
}

// Fast-forwards main to origin's, and answers whether that moved it.
function pull(): boolean {
  const reason = refusePull({
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    changes: git('status', '--porcelain', '--untracked-files=no'),
  });
  if (reason) throw new Stop(reason);
  run('git', ['fetch', 'origin', 'main']);
  const before = git('rev-parse', 'HEAD');
  const after = git('rev-parse', 'FETCH_HEAD');
  if (before === after) return false;
  if (!capture('git', ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD']).ok) {
    // Local commits on main that origin does not have (or origin is behind): leave them to the owner.
    if (capture('git', ['merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD']).ok) return false;
    throw new Stop('main and origin/main have gone apart, so nothing was pulled: merge or rebase them yourself');
  }
  run('git', ['merge', '--ff-only', 'FETCH_HEAD']);
  return true;
}

function running(pattern: string[]): boolean {
  return spawnSync('pgrep', pattern).status === 0;
}

async function waitUntilGone(pattern: string[], seconds: number): Promise<boolean> {
  for (let waited = 0; waited < seconds * 2; waited++) {
    if (!running(pattern)) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return !running(pattern);
}

async function quit(): Promise<void> {
  run('osascript', ['-e', `quit app id "${BUNDLE_ID}"`]);
  await gone();
}

async function gone(): Promise<void> {
  if (!(await waitUntilGone(['-x', PROGRAM], 30))) {
    throw new Stop(
      'Jarvis did not quit within 30 s (a dialog may be open, or `bun run desktop` is running): nothing was opened',
    );
  }
  if (!(await waitUntilGone(['-f', WRAPPER], 10))) {
    throw new Stop(
      "Jarvis quit but its wrapper is still running after 10 s: nothing was opened, so the new app won't use the old wrapper",
    );
  }
}

/** Whether the wrapper of the app just opened answers on /health within COME_UP_SECONDS, with the app still there. */
async function cameUp(): Promise<boolean> {
  const port = process.env.JARVIS_PORT || '8790';
  for (let waited = 0; waited < COME_UP_SECONDS; waited++) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    if (!running(['-x', PROGRAM])) continue;
    const ok = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) })
      .then((response) => response.ok)
      .catch(() => false);
    if (ok) return true;
  }
  return false;
}

/** Copies an app folder whole (ditto keeps its signature and attributes), over whatever was at `to`. */
function copyApp(from: string, to: string): void {
  run('rm', ['-rf', to]);
  run('mkdir', ['-p', join(to, '..')]);
  run('ditto', [from, to]);
}

/** Opens the new app, and with --keep-previous puts the previous one back when the new one does not come up. */
async function openNew(options: Options, kept: boolean): Promise<void> {
  run('open', [APP]);
  if (!options.keepPrevious) {
    console.log(`\nJarvis is open from ${APP}`);
    report(options, 'done');
    return;
  }
  if (await cameUp()) {
    console.log(`\nJarvis is open from ${APP} and answers`);
    report(options, 'done');
    return;
  }
  if (!kept)
    throw new Stop(
      `the new Jarvis did not come up within ${COME_UP_SECONDS} s, and there was no previous one to put back`,
    );
  console.log(`\nThe new Jarvis did not come up within ${COME_UP_SECONDS} s: putting the previous one back`);
  if (running(['-x', PROGRAM])) {
    spawnSync('osascript', ['-e', `quit app id "${BUNDLE_ID}"`]);
    if (!(await waitUntilGone(['-x', PROGRAM], 15))) spawnSync('pkill', ['-x', PROGRAM]);
  }
  await gone();
  copyApp(PREVIOUS, APP);
  run('open', [APP]);
  if (!(await cameUp())) throw new Stop('the new Jarvis did not come up, and the previous one put back did not either');
  console.log(`\nThe previous Jarvis is open again from ${APP}`);
  report(options, 'rolled-back', `the new Jarvis did not come up within ${COME_UP_SECONDS} s`);
}

async function main(options: Options): Promise<void> {
  if (process.platform !== 'darwin') throw new Stop('Jarvis.app is built and opened only on a Mac');
  const moved = options.pull ? pull() : false;
  const wasRunning = running(['-x', PROGRAM]);
  if (options.ifChanged && !moved && existsSync(APP)) {
    console.log('main has nothing new: Jarvis was left as it is');
    report(options, 'done', 'main had nothing new');
    return;
  }
  report(options, 'building');
  // The app as it is now, kept before the build replaces it.
  const kept = options.keepPrevious && existsSync(APP);
  if (kept) copyApp(APP, PREVIOUS);
  run('bun', ['install', '--frozen-lockfile'], 'build-failed');
  run('bun', ['run', 'desktop:build'], 'build-failed');
  if (!existsSync(APP)) throw new Stop(`the build made no ${APP}: Jarvis was left running`, 'build-failed');
  report(options, 'restarting');
  if (wasRunning) await quit();
  if (options.ifChanged && !wasRunning) {
    console.log(`\nJarvis was not running, so it was not opened: ${APP}`);
    report(options, 'done', 'Jarvis was not running, so it was not opened');
    return;
  }
  await openNew(options, kept);
}

if (import.meta.main) {
  let options: Options | undefined;
  try {
    options = parseArgs(process.argv.slice(2));
    await main(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\ndesktop:restart stopped: ${message}`);
    if (options) report(options, error instanceof Stop ? error.state : 'failed', message);
    process.exit(1);
  }
}
