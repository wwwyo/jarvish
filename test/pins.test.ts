import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf8');

function pinned(manifest: string, name: string): string | undefined {
  const line = new RegExp(`^${name} = (?:\\{[^}]*version = )?"=([^"]+)"`, 'm').exec(manifest);
  return line?.[1];
}

function locked(lock: string, name: string): string[] {
  return [...lock.matchAll(new RegExp(`^name = "${name}"\\nversion = "([^"]+)"`, 'gm'))].map((match) => match[1] ?? '');
}

function speechCpp(manifest: string): string | undefined {
  return /^\[package\.metadata\.speech-cpp\]\nversion = "([^"]+)"/m.exec(manifest)?.[1];
}

describe('versions pinned in more than one place', () => {
  const hearing = read('packages', 'hearing', 'Cargo.toml');
  const desktop = read('apps', 'desktop', 'src-tauri', 'Cargo.toml');

  it('checks downloads with the sha2 the hearing crate uses', () => {
    const version = pinned(hearing, 'sha2');
    expect(version).toBeDefined();
    expect(pinned(desktop, 'sha2')).toBe(version);
  });

  it("uses the objc2 crates at the versions Tauri's own build locks", () => {
    const lock = read('apps', 'desktop', 'src-tauri', 'Cargo.lock');
    const names = ['objc2', 'block2', 'objc2-app-kit', 'objc2-foundation', 'objc2-quartz-core'];
    for (const name of names) {
      const version = pinned(desktop, name);
      expect(version, name).toBeDefined();
      expect(locked(lock, name), name).toEqual([version]);
    }
  });

  it('ships the speech.cpp program whose catalog the models follow', () => {
    const version = speechCpp(hearing);
    expect(version).toBeDefined();
    expect(/^const SPEECH_VERSION = '([^']+)';$/m.exec(read('scripts', 'sidecars.ts'))?.[1]).toBe(version);
  });

  it('builds the FluidAudio worker from one exact release', () => {
    expect(read('apps', 'fluid', 'Package.swift')).toMatch(/FluidAudio\.git", exact: "\d+\.\d+\.\d+"/);
  });

  it("downloads the voice kit from the wheels the hearing crate's tests use", () => {
    const kit = read('apps', 'desktop', 'src-tauri', 'src', 'voice_kit.rs').split('pub fn wheels')[0] ?? '';
    const assets = read('packages', 'hearing', 'scripts', 'fetch-test-assets.sh');
    const wheels = [...kit.matchAll(/url: "([^"]+)",\s*sha256: "([0-9a-f]{64})"/g)];
    const members = [...kit.matchAll(/path: "([^"]+)"/g)].map((match) => match[1] ?? '');
    expect(wheels).toHaveLength(3);
    for (const [, url, sha256] of wheels) {
      expect(assets.split(/\s+/).join(' ')).toContain(`fetch ${url} \\ ${sha256} `);
    }
    expect(members).toHaveLength(4);
    for (const member of members) expect(assets).toContain(member);
  });
});
