// The Claude Code program Jarvis runs: the one the Agent SDK ships for this machine, never the owner's own
// `claude`, so Jarvis behaves the same whatever Claude Code the owner has installed (or none).
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { BIN_DIR, BUNDLED } from '../bundled.ts';

const require = createRequire(import.meta.url);

/**
 * In the app's executable, the `claude` the app puts beside it (scripts/sidecars.ts); from the repository, the
 * native program of the SDK's package for this machine (`@anthropic-ai/claude-agent-sdk-<platform>-<arch>`).
 */
export function claudeProgram(bundled: boolean = BUNDLED): string {
  if (bundled) return join(BIN_DIR, 'claude');
  const names = [`${process.platform}-${process.arch}`, `${process.platform}-${process.arch}-musl`];
  for (const name of names) {
    try {
      return require.resolve(`@anthropic-ai/claude-agent-sdk-${name}/claude`);
    } catch {
      // Not installed for this machine; try the next.
    }
  }
  throw new Error(`The Agent SDK has no Claude Code for ${process.platform}-${process.arch}; run bun install.`);
}
