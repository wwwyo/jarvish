// Builds the programs the desktop app ships beside its own (Tauri's externalBin, src-tauri/tauri.bundle.conf.json),
// into src-tauri/binaries/ with the target's name at the end, as Tauri wants them:
// - jarvis-wrapper: the wrapper as one executable (Bun's --compile of wrapper/bin.ts), with SOUL.md and the built-in
//   skills built in, so the app needs neither this repository nor Node; it knows the commit it was built from
//   (wrapper/build.ts)
// - claude: the Claude Code program the Agent SDK ships for the target, which the wrapper runs through the SDK
// - agent-desktop and its macOS helper, and agent-browser: the native programs their packages' launchers run
// - speech: speech.cpp's program (MIT), from its pinned release and checked against its SHA-256; the app runs it as
//   `speech worker` for Qwen3-TTS, Irodori-TTS, Haas and Parakeet (speaking/ and hearing/). It links its library
//   in, so the program alone is enough. speech.cpp has no build for Intel Macs, so there it is a stand-in that says so
// Only for this machine's own target, since the native programs come from the packages installed for it.
//   bun run sidecars (bun run desktop:build runs it first)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { SHIPPED_SKILL_NAMES } from '../wrapper/shipped-skills.ts';

const root = join(import.meta.dirname, '..');
const out = join(root, 'src-tauri', 'binaries');
const require = createRequire(import.meta.url);

const host = /^host: (\S+)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
// speech.cpp's release, pinned like every other dependency.
const SPEECH_VERSION = '0.11.4';
type Speech = { zip: string; sha256: string } | null;
const TARGETS: Record<
  string,
  { bun: string; claude: string; desktop: string; helper?: string; browser: string; speech: Speech }
> = {
  'aarch64-apple-darwin': {
    bun: 'bun-darwin-arm64',
    claude: '@anthropic-ai/claude-agent-sdk-darwin-arm64',
    desktop: 'agent-desktop-darwin-arm64',
    helper: 'agent-desktop-macos-helper-darwin-arm64',
    browser: '@agent-browser/cli-darwin-arm64',
    speech: {
      zip: `speech-${SPEECH_VERSION}-macos-arm64-metal.zip`,
      sha256: 'b7ea49fdc783b91e3f1c32852faec2dc36d9f2e2983d2a656a93fa66973b31b2',
    },
  },
  'x86_64-apple-darwin': {
    bun: 'bun-darwin-x64',
    claude: '@anthropic-ai/claude-agent-sdk-darwin-x64',
    desktop: 'agent-desktop-darwin-x64',
    helper: 'agent-desktop-macos-helper-darwin-x64',
    browser: '@agent-browser/cli-darwin-x64',
    speech: null,
  },
  // Not an app target; only so the executable can be built and tried on Linux.
  'x86_64-unknown-linux-gnu': {
    bun: 'bun-linux-x64',
    claude: '@anthropic-ai/claude-agent-sdk-linux-x64',
    desktop: 'agent-desktop-linux-x64',
    browser: '@agent-browser/cli-linux-x64-gnu',
    speech: {
      zip: `speech-${SPEECH_VERSION}-linux-x64-cpu.zip`,
      sha256: '723afbdd54a01e31cb84797c4f1301426d591e6c9d0c254557034abe6d089502',
    },
  },
};
const target = host ? TARGETS[host] : undefined;
if (!host || !target) throw new Error(`no sidecars for this machine's target: ${host ?? 'unknown'}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// The commit this is built from, -dirty when tracked files have changes, so a build says which it is (wrapper/build.ts).
const git = (...args: string[]) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const commit = git('rev-parse', '--short=12', 'HEAD');
const build = commit && git('status', '--porcelain', '--untracked-files=no') ? `${commit}-dirty` : commit;

// The files the wrapper reads from the repository go in at the same paths (bundled.ts, ROOT).
const files = ['wrapper/SOUL.md', ...SHIPPED_SKILL_NAMES.map((name) => `.agents/skills/${name}/SKILL.md`)];
execFileSync(
  'bun',
  [
    'build',
    '--compile',
    `--target=${target.bun}`,
    '--root=.',
    '--loader=.md:file',
    '--asset-naming=[dir]/[name].[ext]',
    `--define=JARVIS_BUILD=${JSON.stringify(build)}`,
    `--outfile=${join(out, `jarvis-wrapper-${host}`)}`,
    'wrapper/bin.ts',
    ...files,
  ],
  { cwd: root, stdio: 'inherit' },
);

const desktopBin = join(dirname(require.resolve('agent-desktop/package.json')), 'bin');
const browserBin = join(dirname(require.resolve(`${target.browser}/package.json`)), 'bin');
const copies: [string, string][] = [
  [join(dirname(require.resolve(`${target.claude}/package.json`)), 'claude'), 'claude'],
  [join(desktopBin, target.desktop), 'agent-desktop'],
  [join(browserBin, 'agent-browser'), 'agent-browser'],
];
if (target.helper) copies.push([join(desktopBin, target.helper), 'agent-desktop-macos-helper']);
for (const [from, name] of copies) {
  const to = join(out, `${name}-${host}`);
  copyFileSync(from, to);
  chmodSync(to, 0o755);
}

const speech = join(out, `speech-${host}`);
if (target.speech) {
  const work = mkdtempSync(join(tmpdir(), 'jarvis-speech-'));
  try {
    const zip = join(work, target.speech.zip);
    const url = `https://github.com/nyosegawa/speech.cpp/releases/download/v${SPEECH_VERSION}/${target.speech.zip}`;
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--output', zip, url], {
      stdio: 'inherit',
    });
    const sum = createHash('sha256').update(readFileSync(zip)).digest('hex');
    if (sum !== target.speech.sha256) throw new Error(`${target.speech.zip} has SHA-256 ${sum}, not the pinned one`);
    const unpacked = join(work, 'unpacked');
    mkdirSync(unpacked);
    execFileSync('unzip', ['-q', zip, 'speech', '-d', unpacked], { stdio: 'inherit' });
    copyFileSync(join(unpacked, 'speech'), speech);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
} else {
  // The worker's first line is what the app shows when the engine is picked.
  const fatal = JSON.stringify({
    type: 'fatal',
    error: { code: 'unsupported', option: null, message: 'speech.cpp has no build for Intel Macs' },
  });
  writeFileSync(speech, `#!/bin/sh\nprintf '%s\\n' '${fatal}'\nexit 1\n`);
}
chmodSync(speech, 0o755);
console.log(`sidecars for ${host} are in ${out}`);
