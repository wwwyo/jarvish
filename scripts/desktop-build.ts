import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { findIdentities, hasIdentity, SIGNING_IDENTITY, signingConfig } from './signing.ts';

export function buildArgs(identity: string | null): string[] {
  const args = ['tauri', 'build', '--config', 'src-tauri/tauri.bundle.conf.json'];
  return identity ? [...args, '--config', signingConfig(identity)] : args;
}

if (import.meta.main) {
  const identity =
    process.platform === 'darwin' && !process.env.APPLE_SIGNING_IDENTITY && hasIdentity(findIdentities())
      ? SIGNING_IDENTITY
      : null;
  if (process.platform === 'darwin' && !identity && !process.env.APPLE_SIGNING_IDENTITY) {
    console.log(
      `No "${SIGNING_IDENTITY}" certificate: signing ad hoc, so macOS asks for Accessibility again after this build. bun run signing:setup makes the certificate.`,
    );
  }
  const result = spawnSync('bun', ['run', ...buildArgs(identity)], {
    cwd: join(import.meta.dirname, '..', 'apps', 'desktop'),
    stdio: 'inherit',
  });
  process.exit(result.status ?? 1);
}
