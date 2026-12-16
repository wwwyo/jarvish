import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { CUA_DRIVER_VERSION } from '../apps/server/control/cua.ts';
import { SHIPPED_SKILL_NAMES } from '../apps/server/shipped-skills.ts';

const root = join(import.meta.dirname, '..');
const out = join(root, 'apps', 'desktop', 'src-tauri', 'binaries');
const require = createRequire(import.meta.url);

const host = /^host: (\S+)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
const SPEECH_VERSION = '0.11.4';
type Speech = { zip: string; sha256: string } | null;
type Cua = { label: string; sha256: string };
const CUA_MAC: Cua = {
  label: 'darwin-universal',
  sha256: '5a20e20d1decb87a411edbc9bacc5da3496761abd09033a50fba56fe5876c9b9',
};
const TARGETS: Record<string, { bun: string; claude: string; cua: Cua; speech: Speech; fluid: boolean }> = {
  'aarch64-apple-darwin': {
    bun: 'bun-darwin-arm64',
    claude: '@anthropic-ai/claude-agent-sdk-darwin-arm64',
    cua: CUA_MAC,
    speech: {
      zip: `speech-${SPEECH_VERSION}-macos-arm64-metal.zip`,
      sha256: 'b7ea49fdc783b91e3f1c32852faec2dc36d9f2e2983d2a656a93fa66973b31b2',
    },
    fluid: true,
  },
  'x86_64-apple-darwin': {
    bun: 'bun-darwin-x64',
    claude: '@anthropic-ai/claude-agent-sdk-darwin-x64',
    cua: CUA_MAC,
    speech: null,
    fluid: false,
  },
  'x86_64-unknown-linux-gnu': {
    bun: 'bun-linux-x64',
    claude: '@anthropic-ai/claude-agent-sdk-linux-x64',
    cua: { label: 'linux-x86_64', sha256: 'dd1fe766084961b7b13117b87321d7fc501ace870eb2d50330ef94921ba1081e' },
    speech: {
      zip: `speech-${SPEECH_VERSION}-linux-x64-cpu.zip`,
      sha256: '723afbdd54a01e31cb84797c4f1301426d591e6c9d0c254557034abe6d089502',
    },
    fluid: false,
  },
};
const target = host ? TARGETS[host] : undefined;
if (!host || !target) throw new Error(`no sidecars for this machine's target: ${host ?? 'unknown'}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const git = (...args: string[]) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const commit = git('rev-parse', '--short=12', 'HEAD');
const build = commit && git('status', '--porcelain', '--untracked-files=no') ? `${commit}-dirty` : commit;

const files = ['apps/server/SOUL.md', ...SHIPPED_SKILL_NAMES.map((name) => `.agents/skills/${name}/SKILL.md`)];
execFileSync(
  'bun',
  [
    'build',
    '--compile',
    '--no-compile-autoload-dotenv',
    `--target=${target.bun}`,
    '--root=.',
    '--loader=.md:file',
    '--asset-naming=[dir]/[name].[ext]',
    `--define=JARVIS_BUILD=${JSON.stringify(build)}`,
    `--outfile=${join(out, `jarvis-wrapper-${host}`)}`,
    'apps/server/bin.ts',
    ...files,
  ],
  { cwd: root, stdio: 'inherit' },
);

const claude = join(out, `claude-${host}`);
copyFileSync(join(dirname(require.resolve(`${target.claude}/package.json`)), 'claude'), claude);
chmodSync(claude, 0o755);

function download(url: string, sha256: string, work: string): string {
  const file = join(work, url.slice(url.lastIndexOf('/') + 1));
  execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--output', file, url], {
    stdio: 'inherit',
  });
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (sum !== sha256) throw new Error(`${url} has SHA-256 ${sum}, not the pinned one`);
  return file;
}

const cua = join(out, `cua-driver-${host}`);
const cuaWork = mkdtempSync(join(tmpdir(), 'jarvis-cua-'));
try {
  const archive = `cua-driver-rs-${CUA_DRIVER_VERSION}-${target.cua.label}-binary.tar.gz`;
  const url = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER_VERSION}/${archive}`;
  const tarball = download(url, target.cua.sha256, cuaWork);
  const unpacked = join(cuaWork, 'unpacked');
  mkdirSync(unpacked);
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked, 'cua-driver'], { stdio: 'inherit' });
  copyFileSync(join(unpacked, 'cua-driver'), cua);
} finally {
  rmSync(cuaWork, { recursive: true, force: true });
}
chmodSync(cua, 0o755);

function unsupported(message: string): string {
  const fatal = JSON.stringify({ type: 'fatal', error: { code: 'unsupported', option: null, message } });
  return `#!/bin/sh\nprintf '%s\\n' '${fatal}'\nexit 1\n`;
}

const speech = join(out, `speech-${host}`);
if (target.speech) {
  const work = mkdtempSync(join(tmpdir(), 'jarvis-speech-'));
  try {
    const url = `https://github.com/nyosegawa/speech.cpp/releases/download/v${SPEECH_VERSION}/${target.speech.zip}`;
    const zip = download(url, target.speech.sha256, work);
    const unpacked = join(work, 'unpacked');
    mkdirSync(unpacked);
    execFileSync('unzip', ['-q', zip, 'speech', '-d', unpacked], { stdio: 'inherit' });
    copyFileSync(join(unpacked, 'speech'), speech);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
} else {
  writeFileSync(speech, unsupported('speech.cpp has no build for Intel Macs'));
}
chmodSync(speech, 0o755);

const fluid = join(out, `fluid-${host}`);
if (target.fluid) {
  const swift = ['build', '-c', 'release', '--package-path', join(root, 'apps', 'fluid')];
  execFileSync('swift', swift, { stdio: 'inherit' });
  const bin = execFileSync('swift', [...swift, '--show-bin-path'], { encoding: 'utf8' }).trim();
  copyFileSync(join(bin, 'fluid'), fluid);
} else {
  writeFileSync(fluid, unsupported('FluidAudio runs only on Apple silicon Macs'));
}
chmodSync(fluid, 0o755);
console.log(`sidecars for ${host} are in ${out}`);
