import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { ASSET_SUFFIX, BUILT_EXTENSION } from '../wrapper/control/chrome-install.ts';

const source = join(import.meta.dirname, '..', 'extension');

rmSync(BUILT_EXTENSION, { recursive: true, force: true });
mkdirSync(BUILT_EXTENSION, { recursive: true });

const scripts = [
  { entry: 'background.ts', name: 'background.js', format: 'esm' },
  { entry: 'page.ts', name: 'page.js', format: 'iife' },
] as const;

for (const { entry, name, format } of scripts) {
  execFileSync(
    'bun',
    [
      'build',
      join(source, entry),
      `--format=${format}`,
      '--target=browser',
      `--outfile=${join(BUILT_EXTENSION, `${name}${ASSET_SUFFIX}`)}`,
    ],
    { stdio: 'inherit' },
  );
}
copyFileSync(join(source, 'manifest.json'), join(BUILT_EXTENSION, `manifest.json${ASSET_SUFFIX}`));
console.log(`the Chrome extension is built in ${BUILT_EXTENSION}`);
