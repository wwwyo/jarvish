import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DEV_EXTENSION_ID, NATIVE_HOST } from '../../../src/chrome.ts';
import {
  ASSET_SUFFIX,
  EXTENSION_FILES,
  extensionId,
  hostLauncher,
  installExtension,
  registerHost,
  writeLauncher,
} from '../../../wrapper/control/chrome-install.ts';

const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../../extension/manifest.json'), 'utf8')) as {
  key: string;
  permissions: string[];
  host_permissions: string[];
  externally_connectable?: unknown;
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-install-'));
  temps.push(dir);
  return dir;
}

const support = (home: string, ...dir: string[]) => join(home, 'Library', 'Application Support', ...dir);

describe("Jarvis's Chrome extension", () => {
  it("has the ID its native host lets in, from the manifest's key", () => {
    expect(extensionId(manifest.key)).toBe(DEV_EXTENSION_ID);
  });

  it('takes commands only from its native host, never from pages or other extensions', () => {
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(['nativeMessaging', 'debugger', 'scripting', 'tabs', 'tabGroups']),
    );
    expect(manifest.host_permissions).toEqual(['<all_urls>']);
  });
});

describe("registering Jarvis's native host", () => {
  it('writes the host for Chrome and for each Chromium browser the Mac has, and only those', () => {
    const home = temp();
    mkdirSync(support(home, 'BraveSoftware', 'Brave-Browser'), { recursive: true });
    const written = registerHost(home, '/data/chrome-host');
    expect(written).toEqual([
      support(home, 'Google', 'Chrome', 'NativeMessagingHosts', `${NATIVE_HOST}.json`),
      support(home, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts', `${NATIVE_HOST}.json`),
    ]);
    const host = JSON.parse(readFileSync(written[0] ?? '', 'utf8')) as Record<string, unknown>;
    expect(host).toEqual({
      name: NATIVE_HOST,
      description: 'Jarvis on this Mac',
      path: '/data/chrome-host',
      type: 'stdio',
      allowed_origins: [`chrome-extension://${DEV_EXTENSION_ID}/`],
    });
  });

  it('leaves a host already registered as it was, and corrects one that differs', () => {
    const home = temp();
    const [path = ''] = registerHost(home, '/data/chrome-host');
    const first = statSync(path).mtimeMs;
    expect(registerHost(home, '/data/chrome-host')).toEqual([path]);
    expect(statSync(path).mtimeMs).toBe(first);
    writeFileSync(path, '{}');
    registerHost(home, '/data/chrome-host');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ path: '/data/chrome-host' });
  });

  it("starts Jarvis's own program, told where Jarvis listens, and only the user may run it", () => {
    expect(hostLauncher(['/Apps/Jarvis.app/jarvis-wrapper'], "/data/it's/chrome.sock")).toBe(
      `#!/bin/sh\nJARVIS_CHROME_SOCKET='/data/it'\\''s/chrome.sock' exec '/Apps/Jarvis.app/jarvis-wrapper' "$@"\n`,
    );
    const path = join(temp(), 'chrome-host');
    writeLauncher(path, ['/usr/bin/node', '/repo/wrapper/bin.ts'], '/data/control/chrome.sock');
    expect(statSync(path).mode & 0o777).toBe(0o700);
  });
});

describe("putting the extension's files where the user loads them", () => {
  it('copies the built files without their build suffix', () => {
    const built = temp();
    const folder = join(temp(), 'chrome-extension');
    for (const name of EXTENSION_FILES) writeFileSync(join(built, `${name}${ASSET_SUFFIX}`), `${name} body`);
    expect(installExtension(built, folder)).toBe('installed');
    for (const name of EXTENSION_FILES) expect(readFileSync(join(folder, name), 'utf8')).toBe(`${name} body`);
  });

  it('says so when the extension was not built', () => {
    expect(installExtension(temp(), join(temp(), 'chrome-extension'))).toBe('not-built');
  });
});
