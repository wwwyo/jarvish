import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUNDLED = import.meta.url.startsWith('file:///$bunfs/');

export const ROOT = BUNDLED ? '/$bunfs/root/' : fileURLToPath(new URL('../', import.meta.url));

export const BIN_DIR = dirname(process.execPath);

export interface ScriptRuntime {
  command: string;
  env: Record<string, string>;
}

// oxlint-disable-next-line jarvish/no-comments
/**
 * What runs a plugin's JavaScript (the memory plugin's server and its `memory log`) in place of `node`, so Jarvis
 * needs no Node on the Mac: in the executable, the executable itself acting as Bun (BUN_BE_BUN, Bun's own switch for
 * a --compile'd program), which starts as fast as a program of its own and adds nothing to the app; from the
 * repository, the Node the wrapper runs on.
 */
export function scriptRuntime(bundled: boolean = BUNDLED): ScriptRuntime {
  return { command: process.execPath, env: bundled ? { BUN_BE_BUN: '1' } : {} };
}
