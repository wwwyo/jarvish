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
