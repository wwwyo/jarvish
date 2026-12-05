// The wrapper runs two ways: from this repository with Node (`bun run wrapper`), or as the one executable the
// desktop app ships (`bun run sidecars`, Bun's `--compile`), with its own files built into it.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** True in the executable the app ships: its modules and files live in Bun's built-in folder. */
export const BUNDLED = import.meta.url.startsWith('file:///$bunfs/');

/** The repository's root, or the built-in folder holding the same files at the same paths below it. */
export const ROOT = BUNDLED ? '/$bunfs/root/' : fileURLToPath(new URL('../', import.meta.url));

/** In the executable, the folder it sits in, where the app also puts agent-desktop and agent-browser. */
export const BIN_DIR = dirname(process.execPath);

/** A program that runs a JavaScript file where a plugin would run `node`: the command and what it adds to the env. */
export interface ScriptRuntime {
  command: string;
  env: Record<string, string>;
}

/**
 * What runs a plugin's JavaScript (the memory plugin's server and its `memory log`) in place of `node`, so Jarvis
 * needs no Node on the Mac: in the executable, the executable itself acting as Bun (BUN_BE_BUN, Bun's own switch for
 * a --compile'd program), which starts as fast as a program of its own and adds nothing to the app; from the
 * repository, the Node the wrapper runs on.
 */
export function scriptRuntime(bundled: boolean = BUNDLED): ScriptRuntime {
  return { command: process.execPath, env: bundled ? { BUN_BE_BUN: '1' } : {} };
}
