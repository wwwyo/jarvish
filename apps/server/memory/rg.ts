export const RG_HELP = `Supported options (same meaning as ripgrep):
  PATTERN                      first positional unless -e is given
  -e, --regexp PATTERN         a pattern; repeat for several
  -F, --fixed-strings          patterns are literal text
  -i, --ignore-case            -s, --case-sensitive (default)   -S, --smart-case
  -w, --word-regexp            -x, --line-regexp                -v, --invert-match
  -l, --files-with-matches     -c, --count                      -o, --only-matching
  -n, --line-number (default)  -N, --no-line-number
  -A, --after-context NUM      -B, --before-context NUM         -C, --context NUM
  -m, --max-count NUM          matches per file
  -g, --glob GLOB              file names to include, !GLOB to exclude ("*.md" facts, "*.jsonl" raw log)
  [PATH ...]                   facts/, log/ or files in them (default: both)`;

export interface RgOptions {
  patterns: string[];
  fixed: boolean;
  caseMode: 'sensitive' | 'insensitive' | 'smart';
  word: boolean;
  line: boolean;
  invert: boolean;
  mode: 'lines' | 'files' | 'count' | 'only';
  lineNumbers: boolean;
  after: number;
  before: number;
  maxCount: number;
  globs: string[];
  paths: string[];
}

export interface RgFile {
  path: string;
  text: string;
  searched?: (line: string) => boolean;
}

export class RgUsageError extends Error {}

const FLAGS: Record<string, (o: RgOptions) => void> = {
  '-F': (o) => (o.fixed = true),
  '--fixed-strings': (o) => (o.fixed = true),
  '-i': (o) => (o.caseMode = 'insensitive'),
  '--ignore-case': (o) => (o.caseMode = 'insensitive'),
  '-s': (o) => (o.caseMode = 'sensitive'),
  '--case-sensitive': (o) => (o.caseMode = 'sensitive'),
  '-S': (o) => (o.caseMode = 'smart'),
  '--smart-case': (o) => (o.caseMode = 'smart'),
  '-w': (o) => (o.word = true),
  '--word-regexp': (o) => (o.word = true),
  '-x': (o) => (o.line = true),
  '--line-regexp': (o) => (o.line = true),
  '-v': (o) => (o.invert = true),
  '--invert-match': (o) => (o.invert = true),
  '-l': (o) => (o.mode = 'files'),
  '--files-with-matches': (o) => (o.mode = 'files'),
  '-c': (o) => (o.mode = 'count'),
  '--count': (o) => (o.mode = 'count'),
  '-o': (o) => (o.mode = 'only'),
  '--only-matching': (o) => (o.mode = 'only'),
  '-n': (o) => (o.lineNumbers = true),
  '--line-number': (o) => (o.lineNumbers = true),
  '-N': (o) => (o.lineNumbers = false),
  '--no-line-number': (o) => (o.lineNumbers = false),
};

const VALUED: Record<string, (o: RgOptions, value: string) => void> = {
  '-e': (o, v) => o.patterns.push(v),
  '--regexp': (o, v) => o.patterns.push(v),
  '-A': (o, v) => (o.after = count(v)),
  '--after-context': (o, v) => (o.after = count(v)),
  '-B': (o, v) => (o.before = count(v)),
  '--before-context': (o, v) => (o.before = count(v)),
  '-C': (o, v) => (o.after = o.before = count(v)),
  '--context': (o, v) => (o.after = o.before = count(v)),
  '-m': (o, v) => (o.maxCount = count(v)),
  '--max-count': (o, v) => (o.maxCount = count(v)),
  '-g': (o, v) => o.globs.push(v),
  '--glob': (o, v) => o.globs.push(v),
};

function count(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new RgUsageError(`not a count: ${value}`);
  return n;
}

export function parseRgArgs(args: readonly string[]): RgOptions {
  const o: RgOptions = {
    patterns: [],
    fixed: false,
    caseMode: 'sensitive',
    word: false,
    line: false,
    invert: false,
    mode: 'lines',
    lineNumbers: true,
    after: 0,
    before: 0,
    maxCount: Number.POSITIVE_INFINITY,
    globs: [],
    paths: [],
  };
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const valued = VALUED[name];
    if (valued) {
      const value = eq > 0 ? arg.slice(eq + 1) : args[++i];
      if (value === undefined) throw new RgUsageError(`${name} needs a value`);
      valued(o, value);
      continue;
    }
    const flag = FLAGS[name];
    if (flag && eq < 0) {
      flag(o);
      continue;
    }
    if (!arg.startsWith('--') && arg.length > 2) {
      let rest = arg.slice(1);
      while (rest) {
        const short = `-${rest[0]}`;
        rest = rest.slice(1);
        const shortValued = VALUED[short];
        if (shortValued) {
          const value = rest || args[++i];
          if (value === undefined) throw new RgUsageError(`${short} needs a value`);
          shortValued(o, value);
          rest = '';
        } else if (FLAGS[short]) (FLAGS[short] as (o: RgOptions) => void)(o);
        else throw new RgUsageError(`unsupported option ${short}\n${RG_HELP}`);
      }
      continue;
    }
    throw new RgUsageError(`unsupported option ${arg}\n${RG_HELP}`);
  }
  if (o.patterns.length === 0) {
    const pattern = positionals.shift();
    if (pattern === undefined) throw new RgUsageError(`no pattern given\n${RG_HELP}`);
    o.patterns.push(pattern);
  }
  o.paths = positionals;
  return o;
}

export function compile(o: RgOptions): RegExp {
  const sources = o.patterns.map((p) => (o.fixed ? p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') : p));
  let source = sources.map((s) => `(?:${s})`).join('|');
  if (o.word) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  if (o.line) source = `^(?:${source})$`;
  const insensitive =
    o.caseMode === 'insensitive' || (o.caseMode === 'smart' && !o.patterns.some((p) => /\p{Lu}/u.test(p)));
  try {
    return new RegExp(source, `gu${insensitive ? 'i' : ''}`);
  } catch (error) {
    throw new RgUsageError(`regex parse error: ${(error as Error).message}`);
  }
}

export interface RgResult {
  output: string;
  files: string[];
}

export function rg(files: readonly RgFile[], o: RgOptions): RgResult {
  const regex = compile(o);
  const out: string[] = [];
  const matched: string[] = [];
  const contextual = o.mode === 'lines' && (o.after > 0 || o.before > 0);
  for (const file of files) {
    const base = file.path.slice(file.path.lastIndexOf('/') + 1);
    if (!globsAllow(o.globs, base)) continue;
    const lines = file.text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const searched = lines.map((line) => file.searched?.(line) ?? true);
    const hits: number[] = [];
    for (let i = 0; i < lines.length && hits.length < o.maxCount; i++) {
      if (!searched[i]) continue;
      regex.lastIndex = 0;
      if (regex.test(lines[i] as string) !== o.invert) hits.push(i);
    }
    if (hits.length === 0) continue;
    matched.push(file.path);
    if (o.mode === 'files') {
      out.push(file.path);
      continue;
    }
    if (o.mode === 'count') {
      out.push(`${file.path}:${hits.length}`);
      continue;
    }
    const prefix = (i: number, sep: string) => `${file.path}${sep}${o.lineNumbers ? `${i + 1}${sep}` : ''}`;
    if (o.mode === 'only') {
      for (const i of hits) {
        if (o.invert) continue;
        regex.lastIndex = 0;
        for (const m of (lines[i] as string).matchAll(regex)) if (m[0]) out.push(`${prefix(i, ':')}${m[0]}`);
      }
      continue;
    }
    if (!contextual) {
      for (const i of hits) out.push(`${prefix(i, ':')}${lines[i]}`);
      continue;
    }
    const shown = lines.flatMap((_, i) => (searched[i] ? [i] : []));
    const place = new Map(shown.map((line, k) => [line, k]));
    const hitSet = new Set(hits);
    let last = -2;
    for (const i of hits) {
      const at = place.get(i) as number;
      const from = Math.max(0, at - o.before, last + 1);
      const to = Math.min(shown.length - 1, at + o.after);
      if (out.length > 0 && from > last + 1) out.push('--');
      for (let k = from; k <= to; k++) {
        const j = shown[k] as number;
        out.push(`${prefix(j, hitSet.has(j) ? ':' : '-')}${lines[j]}`);
      }
      last = Math.max(last, to);
    }
  }
  return { output: out.length ? `${out.join('\n')}\n` : '', files: matched };
}

export function globsAllow(globs: readonly string[], name: string): boolean {
  const include = globs.filter((g) => !g.startsWith('!'));
  const exclude = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1));
  if (exclude.some((g) => globToRegex(g).test(name))) return false;
  return include.length === 0 || include.some((g) => globToRegex(g).test(name));
}

function globToRegex(glob: string): RegExp {
  const base = glob.slice(glob.lastIndexOf('/') + 1);
  const source = base
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${source}$`, 'u');
}
