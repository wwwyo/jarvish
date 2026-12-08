import { describe, expect, it } from 'vitest';

import {
  fileToolPermissions,
  hostsKey,
  NETWORK_HOST,
  runsOutsideSandbox,
  sandboxSettings,
  secretVariables,
} from '../../wrapper/claude-code/sandbox.ts';

const places = {
  home: '/Users/owner',
  workDir: '/Users/owner/Jarvis',
  hidden: ['/Users/owner/Library/Application Support/Jarvis'],
  readable: [],
  hosts: [],
  secretVariables: [],
};

describe("the sandbox Jarvis's commands run in", () => {
  it('reads and writes only the work folder, hides the home and Jarvis’s own data, and reaches no network', () => {
    expect(sandboxSettings(places)).toEqual({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: true,
      network: { strictAllowlist: true, allowedDomains: [] },
      filesystem: {
        denyRead: ['/Users/owner', '/Users/owner/Library/Application Support/Jarvis'],
        allowRead: [
          '/Users/owner/Jarvis',
          '/Users/owner/.gitconfig',
          '/Users/owner/.config/git/config',
          '/Users/owner/.config/git/ignore',
          '/Users/owner/.config/git/attributes',
        ],
      },
      credentials: { envVars: [] },
    });
  });

  it('lets commands reach only the hosts the owner allowed, read the paths debug mode opens, and see no secret', () => {
    const settings = sandboxSettings({
      ...places,
      readable: ['/Users/owner/src/jarvish', '/Users/owner/Library/Application Support/Jarvis/wrapper.log'],
      hosts: ['registry.npmjs.org', '*.github.com'],
      secretVariables: ['GITHUB_TOKEN'],
    });
    expect(settings.network?.allowedDomains).toEqual(['registry.npmjs.org', '*.github.com']);
    expect(settings.network?.strictAllowlist).toBe(true);
    expect(settings.filesystem?.allowRead).toEqual(
      expect.arrayContaining([
        '/Users/owner/src/jarvish',
        '/Users/owner/Library/Application Support/Jarvis/wrapper.log',
      ]),
    );
    expect(settings.credentials?.envVars).toEqual([{ name: 'GITHUB_TOKEN', mode: 'deny' }]);
  });

  it('opens the Git settings where their links lead, since the sandbox judges the place a link leads to', () => {
    const real = (path: string) =>
      path === '/Users/owner/.gitconfig'
        ? '/Users/owner/src/dotfiles/gitconfig'
        : path.endsWith('ignore')
          ? path
          : null;
    expect(sandboxSettings(places, real).filesystem?.allowRead).toEqual([
      '/Users/owner/Jarvis',
      '/Users/owner/.gitconfig',
      '/Users/owner/src/dotfiles/gitconfig',
      '/Users/owner/.config/git/config',
      '/Users/owner/.config/git/ignore',
      '/Users/owner/.config/git/attributes',
    ]);
  });

  it('keeps the file tools to the work folder, with the paths debug mode opens', () => {
    expect(fileToolPermissions([])).toEqual({
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    });
    expect(fileToolPermissions(['/r', '/r', '/log'])).toMatchObject({ blockReadsExemptPaths: ['/r', '/log'] });
  });

  it('hides every variable that may hold a secret, the MCP servers’ own and the traces’ token', () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/Users/owner',
      GITHUB_TOKEN: 'x',
      SSH_AUTH_SOCK: 'x',
      NOTION_SPACE: 'x',
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x',
      LANG: 'ja_JP.UTF-8',
    };
    expect(secretVariables(env, new Set(['NOTION_SPACE']))).toEqual([
      'GITHUB_TOKEN',
      'NOTION_SPACE',
      'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
      'SSH_AUTH_SOCK',
    ]);
  });

  it('knows a command asked to run outside the sandbox', () => {
    expect(runsOutsideSandbox('Bash', { command: 'gh pr list', dangerouslyDisableSandbox: true })).toBe(true);
    expect(runsOutsideSandbox('Bash', { command: 'ls' })).toBe(false);
    expect(runsOutsideSandbox('Bash', { command: 'ls', dangerouslyDisableSandbox: 'true' })).toBe(false);
    expect(runsOutsideSandbox('Read', { dangerouslyDisableSandbox: true })).toBe(false);
  });

  it('takes a host name or *.name, lower-cased, and nothing else', () => {
    expect(NETWORK_HOST.parse(' API.Example.COM ')).toBe('api.example.com');
    expect(NETWORK_HOST.parse('*.example.com')).toBe('*.example.com');
    for (const wrong of ['example', 'http://example.com', 'example.com:80', '*.com', 'a..com', 'ex ample.com']) {
      expect(NETWORK_HOST.safeParse(wrong).success).toBe(false);
    }
    expect(hostsKey(['b.com', 'a.com'])).toBe(hostsKey(['a.com', 'b.com']));
  });
});
