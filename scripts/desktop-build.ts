// bun run desktop:build after the sidecars: tauri build with the bundle's config, signed with the owner's own
// certificate when it is in their keychain (scripts/signing.ts), so macOS keeps what they allowed Jarvis across
// builds. Without it, and on any other system, tauri build signs as it always has.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { findIdentities, hasIdentity, SIGNING_IDENTITY, signingConfig } from './signing.ts';

/** tauri build's arguments: the bundle's config, then the signing config when there is an identity to use. */
export function buildArgs(identity: string | null): string[] {
  const args = ['tauri', 'build', '--config', 'src-tauri/tauri.bundle.conf.json'];
  return identity ? [...args, '--config', signingConfig(identity)] : args;
}

if (import.meta.main) {
  // An identity the owner gives tauri themselves (APPLE_SIGNING_IDENTITY) comes first.
  const identity =
    process.platform === 'darwin' && !process.env.APPLE_SIGNING_IDENTITY && hasIdentity(findIdentities())
      ? SIGNING_IDENTITY
      : null;
  if (process.platform === 'darwin' && !identity && !process.env.APPLE_SIGNING_IDENTITY) {
    console.log(
      `No "${SIGNING_IDENTITY}" certificate: signing ad hoc, so macOS asks for Accessibility again after this build. bun run signing:setup makes the certificate.`,
    );
  }
  const result = spawnSync('bun', ['x', ...buildArgs(identity)], {
    cwd: join(import.meta.dirname, '..'),
    stdio: 'inherit',
  });
  process.exit(result.status ?? 1);
}
