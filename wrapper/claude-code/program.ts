import { createRequire } from 'node:module';
import { join } from 'node:path';

import { BIN_DIR, BUNDLED } from '../bundled.ts';

const require = createRequire(import.meta.url);

export function claudeProgram(bundled: boolean = BUNDLED): string {
  if (bundled) return join(BIN_DIR, 'claude');
  const names = [`${process.platform}-${process.arch}`, `${process.platform}-${process.arch}-musl`];
  for (const name of names) {
    try {
      return require.resolve(`@anthropic-ai/claude-agent-sdk-${name}/claude`);
    } catch {}
  }
  throw new Error(`The Agent SDK has no Claude Code for ${process.platform}-${process.arch}; run bun install.`);
}
