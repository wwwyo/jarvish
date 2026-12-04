import { describe, expect, it } from 'vitest';

import { buildArgs } from '../../scripts/desktop-build.ts';
import {
  certificateConfig,
  describeSignature,
  hasIdentity,
  SIGNING_IDENTITY,
  signingConfig,
} from '../../scripts/signing.ts';

describe('signing Jarvis.app the same way on every build', () => {
  it('builds with the bundle config, and signs with the certificate only when there is one', () => {
    expect(buildArgs(null)).toEqual(['tauri', 'build', '--config', 'src-tauri/tauri.bundle.conf.json']);
    const signed = buildArgs(SIGNING_IDENTITY);
    expect(signed.slice(0, 4)).toEqual(buildArgs(null));
    expect(JSON.parse(signed[5] ?? '')).toEqual({
      bundle: { macOS: { signingIdentity: 'Jarvis Local Signing', hardenedRuntime: false } },
    });
    expect(signingConfig('x')).toContain('"signingIdentity":"x"');
  });

  it('finds the certificate in find-identity, trusted or not yet', () => {
    const listed = `Policy: Code Signing
  Matching identities
  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Jarvis Local Signing" (CSSMERR_TP_NOT_TRUSTED)
     1 identities found
`;
    expect(hasIdentity(listed)).toBe(true);
    expect(hasIdentity('  1) ABC "Apple Development: someone"\n')).toBe(false);
    expect(hasIdentity('')).toBe(false);
  });

  it('tells an ad hoc signature from the certificate', () => {
    expect(describeSignature('Executable=/x\nIdentifier=dev.wwwyo.jarvis\nSignature=adhoc\n')).toBe('adhoc');
    expect(describeSignature('Identifier=dev.wwwyo.jarvis\nAuthority=Jarvis Local Signing\n')).toEqual({
      authority: 'Jarvis Local Signing',
    });
    expect(describeSignature('code object is not signed at all')).toBe('unsigned');
  });

  it('makes a certificate for code signing only', () => {
    const config = certificateConfig();
    expect(config).toContain('CN = Jarvis Local Signing');
    expect(config).toContain('extendedKeyUsage = critical, codeSigning');
    expect(config).toContain('CA:FALSE');
  });
});
