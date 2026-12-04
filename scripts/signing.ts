// Signs Jarvis.app the same way on every build, so macOS keeps what the owner allowed it.
//
// macOS ties Accessibility and the microphone to the app's signature. With no identity, `tauri build` signs ad hoc,
// and an ad hoc signature names the exact build (its cdhash): every rebuild is a new app to macOS, so the owner is
// asked again after each `desktop:restart`. A certificate of the owner's own in their login keychain, the same on
// every build, keeps the signature's requirement the same (the bundle id and that certificate), and what they
// allowed stays allowed.
//
// The certificate is made once, on the owner's Mac and only when they run it themselves:
//   bun run signing:setup            make the certificate SIGNING_IDENTITY in the login keychain (asks nothing of
//                                    Jarvis; macOS asks for the owner's password to trust it for code signing)
//   bun run signing:setup --check    change nothing: say how the built Jarvis.app is signed and whether the
//                                    certificate is there
// desktop:build (scripts/desktop-build.ts) signs with it when it is there, and ad hoc as before when it is not.
// The private key never leaves the keychain; the one-time file the key travels in is made and removed here.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The certificate's name, which is also the identity codesign is given. */
export const SIGNING_IDENTITY = 'Jarvis Local Signing';

/**
 * What desktop:build adds to the bundle's config when the certificate is there: sign with it, and without the
 * hardened runtime, whose library validation would refuse the ONNX Runtime the voice loads at run time (a library
 * signed by someone else). The app is built for its owner's own Mac and never notarized.
 */
export function signingConfig(identity: string): string {
  return JSON.stringify({ bundle: { macOS: { signingIdentity: identity, hardenedRuntime: false } } });
}

/** Whether `security find-identity -p codesigning`'s output lists the identity (trusted or not yet). */
export function hasIdentity(findIdentityOutput: string, identity = SIGNING_IDENTITY): boolean {
  return findIdentityOutput.split('\n').some((line) => line.includes(`"${identity}"`));
}

/** How codesign -dv describes a signature: ad hoc, the certificate's name, or not signed. */
export function describeSignature(codesignOutput: string): 'adhoc' | 'unsigned' | { authority: string } {
  if (/^Signature=adhoc$/m.test(codesignOutput)) return 'adhoc';
  const authority = /^Authority=(.+)$/m.exec(codesignOutput)?.[1];
  return authority ? { authority } : 'unsigned';
}

/** The OpenSSL config for a self-signed certificate that macOS takes for code signing. */
export function certificateConfig(identity = SIGNING_IDENTITY): string {
  return [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = ext',
    'prompt = no',
    '[dn]',
    `CN = ${identity}`,
    '[ext]',
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = critical, codeSigning',
    '',
  ].join('\n');
}

export function findIdentities(): string {
  return spawnSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }).stdout ?? '';
}

function step(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed`);
}

function check(app: string): void {
  const signed = spawnSync('codesign', ['-dv', '--verbose=2', app], { encoding: 'utf8' });
  const signature = describeSignature(`${signed.stdout ?? ''}${signed.stderr ?? ''}`);
  if (signed.status !== 0) console.log(`${app}: not built yet, or not signed.`);
  else if (signature === 'adhoc')
    console.log(`${app} is signed ad hoc: macOS takes each build as a new app and asks for Accessibility again.`);
  else if (signature === 'unsigned') console.log(`${app} is not signed.`);
  else console.log(`${app} is signed by "${signature.authority}".`);
  console.log(
    hasIdentity(findIdentities())
      ? `The certificate "${SIGNING_IDENTITY}" is in the keychain: desktop:build signs with it.`
      : `The certificate "${SIGNING_IDENTITY}" is not there yet: bun run signing:setup makes it.`,
  );
}

function setup(): void {
  if (hasIdentity(findIdentities())) {
    console.log(`The certificate "${SIGNING_IDENTITY}" is already in the keychain. Nothing was changed.`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-signing-'));
  // The one-time file the key goes into the keychain in needs a passphrase; it is random, used once and never shown.
  const transfer = randomBytes(24).toString('hex');
  try {
    writeFileSync(join(dir, 'cert.cnf'), certificateConfig(), { mode: 0o600 });
    const key = join(dir, 'key.pem');
    const cert = join(dir, 'cert.pem');
    const bundle = join(dir, 'identity.p12');
    // macOS's own openssl (LibreSSL), whose PKCS#12 the keychain reads.
    step('/usr/bin/openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '3650',
      '-keyout',
      key,
      '-out',
      cert,
      '-config',
      join(dir, 'cert.cnf'),
    ]);
    step(
      '/usr/bin/openssl',
      [
        'pkcs12',
        '-export',
        '-inkey',
        key,
        '-in',
        cert,
        '-name',
        SIGNING_IDENTITY,
        '-out',
        bundle,
        '-passout',
        'env:JARVIS_TRANSFER',
      ],
      { JARVIS_TRANSFER: transfer },
    );
    // Into the login keychain, the key usable by codesign without a prompt each build.
    step('security', ['import', bundle, '-k', 'login.keychain', '-P', transfer, '-T', '/usr/bin/codesign']);
    // Trusted for code signing only, for this user; macOS asks for the owner's password here.
    step('security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'codeSign', '-k', 'login.keychain', cert]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(
    `Made "${SIGNING_IDENTITY}" in the login keychain. Build again (bun run desktop:restart), then allow Jarvis in System Settings > Privacy & Security > Accessibility once more; from then on it stays allowed across builds.`,
  );
}

if (import.meta.main) {
  if (process.platform !== 'darwin') {
    console.error('signing:setup runs only on a Mac.');
    process.exit(2);
  }
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--check' && args.length === 1) {
      check(join(import.meta.dirname, '..', 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Jarvis.app'));
    } else if (args.length === 0) {
      setup();
    } else {
      console.error(`unknown option: ${args.join(' ')} (use --check, or nothing)`);
      process.exit(2);
    }
  } catch (error) {
    console.error(`signing:setup: ${(error as Error).message}`);
    process.exit(1);
  }
}
