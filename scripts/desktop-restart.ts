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
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
// The bundle id (identifier in src-tauri/tauri.conf.json), the program's name (src-tauri/Cargo.toml) and where
// `tauri build` puts the app.
export const BUNDLE_ID = 'dev.wwwyo.jarvis';
export const PROGRAM = 'jarvis';
export const APP = join(root, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Jarvis.app');
// The wrapper the app starts from inside its bundle; the app kills it when it quits.
const WRAPPER = '.app/Contents/MacOS/jarvis-wrapper';

export type Options = { pull: boolean; ifChanged: boolean };

export function parseArgs(args: readonly string[]): Options {
  const options: Options = { pull: true, ifChanged: false };
  for (const arg of args) {
    if (arg === '--no-pull') options.pull = false;
    else if (arg === '--if-changed') options.ifChanged = true;
    else throw new Error(`unknown option: ${arg} (use --no-pull or --if-changed)`);
  }
  if (!options.pull && options.ifChanged) throw new Error('--if-changed needs the pull: leave out --no-pull');
  return options;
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

class Stop extends Error {}

function capture(command: string, args: readonly string[]): { ok: boolean; out: string } {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim() };
}

function run(command: string, args: readonly string[]): void {
  console.log(`\n$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Stop(`${command} ${args.join(' ')} failed`);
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

async function main(options: Options): Promise<void> {
  if (process.platform !== 'darwin') throw new Stop('Jarvis.app is built and opened only on a Mac');
  const moved = options.pull ? pull() : false;
  const wasRunning = running(['-x', PROGRAM]);
  if (options.ifChanged && !moved && existsSync(APP)) {
    console.log('main has nothing new: Jarvis was left as it is');
    return;
  }
  run('bun', ['install', '--frozen-lockfile']);
  run('bun', ['run', 'desktop:build']);
  if (!existsSync(APP)) throw new Stop(`the build made no ${APP}: Jarvis was left running`);
  if (wasRunning) await quit();
  if (options.ifChanged && !wasRunning) {
    console.log(`\nJarvis was not running, so it was not opened: ${APP}`);
    return;
  }
  run('open', [APP]);
  console.log(`\nJarvis is open from ${APP}`);
}

if (import.meta.main) {
  try {
    await main(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`\ndesktop:restart stopped: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
