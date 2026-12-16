import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUNDLED = import.meta.url.startsWith('file:///$bunfs/');

export const ROOT = BUNDLED ? '/$bunfs/root/' : fileURLToPath(new URL('../../', import.meta.url));

export const BIN_DIR = dirname(process.execPath);
