import { realpathSync } from 'node:fs';
import { join } from 'node:path';

import type { SandboxSettings } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

export const MAX_HOSTS = 100;

export const NETWORK_HOST = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/);

export const GIT_SETTINGS = ['.gitconfig', '.config/git/config', '.config/git/ignore', '.config/git/attributes'];

const SECRET_VARIABLE = /auth|token|key|secret|password|credential|cookie|session/i;

const ALWAYS_SECRET = ['OTEL_EXPORTER_OTLP_TRACES_HEADERS'];

export interface SandboxPlaces {
  home: string;
  workDir: string;
  hidden: readonly string[];
  readable: readonly string[];
  hosts: readonly string[];
  secretVariables: readonly string[];
}

export class CommandSandbox {
  readonly #places: Omit<SandboxPlaces, 'hosts'>;
  readonly #hosts: () => readonly string[];
  #applied: readonly string[];

  constructor(places: Omit<SandboxPlaces, 'hosts'>, hosts: () => readonly string[]) {
    this.#places = places;
    this.#hosts = hosts;
    this.#applied = hosts();
  }

  settings(): SandboxSettings {
    return sandboxSettings({ ...this.#places, hosts: this.#applied });
  }

  async followHosts(apply: (settings: SandboxSettings) => Promise<boolean>): Promise<void> {
    const hosts = this.#hosts();
    if (hostsKey(hosts) === hostsKey(this.#applied)) return;
    if (await apply(sandboxSettings({ ...this.#places, hosts }))) this.#applied = hosts;
  }
}

export function sandboxSettings(
  places: SandboxPlaces,
  realPath: (path: string) => string | null = existingRealPath,
): SandboxSettings {
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: true,
    network: { strictAllowlist: true, allowedDomains: [...places.hosts] },
    filesystem: {
      denyRead: unique([places.home, ...places.hidden]),
      allowRead: unique([places.workDir, ...places.readable, ...gitSettings(places.home, realPath)]),
    },
    credentials: {
      envVars: places.secretVariables.map((name) => ({ name, mode: 'deny' as const })),
    },
  };
}

export function fileToolPermissions(readable: readonly string[]): Record<string, unknown> {
  return {
    blockReadsOutsideWorkingDirectories: true,
    blockWritesOutsideWorkingDirectories: true,
    ...(readable.length > 0 ? { blockReadsExemptPaths: unique(readable) } : {}),
  };
}

export function secretVariables(env: Record<string, string>, named: ReadonlySet<string>): string[] {
  return Object.keys(env)
    .filter((key) => named.has(key) || SECRET_VARIABLE.test(key) || ALWAYS_SECRET.includes(key))
    .sort();
}

export function runsOutsideSandbox(toolName: string, input: unknown): boolean {
  if (toolName !== 'Bash' || !input || typeof input !== 'object') return false;
  return (input as Record<string, unknown>).dangerouslyDisableSandbox === true;
}

export function hostsKey(hosts: readonly string[]): string {
  return [...hosts].sort().join(' ');
}

function gitSettings(home: string, realPath: (path: string) => string | null): string[] {
  return GIT_SETTINGS.flatMap((path) => {
    const link = join(home, path);
    const real = realPath(link);
    return real && real !== link ? [link, real] : [link];
  });
}

function existingRealPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths.filter(Boolean))];
}
