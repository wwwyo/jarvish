import type { Work, WorkKind, WorkState } from '@navie/shared/work.ts';

export const HIDDEN = '••••';
export const MAX_DEBUG_WORKS = 50;
export const MAX_TASK_SHOWN = 600;
export const MAX_REPORT_SHOWN = 800;

export interface DebugWork {
  id: string;
  title: string;
  kind: WorkKind;
  state: WorkState;
  steps: number;
  total: number | null;
  recentSteps: string[];
  startedAt: string | null;
  endedAt: string | null;
  task: string;
  report: string;
}

const SECRET_LIKE_NAME =
  'token|secret|passw(?:or)?d|api[_-]?key|private[_-]?key|access[_-]?key|credential|authorization';

const VALUE = `[^\\s"'\`&,;)}\\]]*[^\\s"'\`&,;)}\\].]`;

const SECRET_SHAPES: readonly [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  [/(\/\/[^/\s:@]+:)[^/\s@]+@/g, `$1${HIDDEN}@`],
  [
    new RegExp(`((?<![\\w-])--?(?:[a-z0-9]+[-_])*(?:${SECRET_LIKE_NAME}|key)\\b)(=|\\s+)(?!-)${VALUE}`, 'gi'),
    `$1$2${HIDDEN}`,
  ],
  [new RegExp(`((?<![\\w-])(?:-u|--user)(?:=|\\s+)[^\\s:"']+:)${VALUE}`, 'g'), `$1${HIDDEN}`],
  [new RegExp(`(?<=\\b(?:mysql|mariadb)[\\w-]*\\s[^\\n|;&]*?(?<![\\w-]))-p(?=[^\\s-])${VALUE}`, 'g'), `-p${HIDDEN}`],
  [new RegExp(`(\\b[\\w.-]*(?:${SECRET_LIKE_NAME})[\\w.-]*["']?\\s*[:=]\\s*["']?)${VALUE}`, 'gi'), `$1${HIDDEN}`],
  [/\bsk-[\w-]{16,}/g, HIDDEN],
  [/\b(?:[sr]k_(?:live|test)|whsec)_[A-Za-z0-9]{10,}/g, HIDDEN],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{30,})/g, HIDDEN],
  [/\bxox[abposr]-[\w-]{10,}/g, HIDDEN],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, HIDDEN],
  [/\bAIza[\w-]{30,}/g, HIDDEN],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, HIDDEN],
];

const SECRET_ENV = new RegExp(SECRET_LIKE_NAME, 'i');
const MIN_KNOWN = 8;

export function secretValues(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_ENV.test(name) && typeof value === 'string' && value.length >= MIN_KNOWN)
    .map(([, value]) => value as string);
}

export function hideSecrets(text: string, known: readonly string[] = []): string {
  let hidden = text;
  for (const value of known) hidden = hidden.split(value).join(HIDDEN);
  for (const [shape, replacement] of SECRET_SHAPES) hidden = hidden.replace(shape, replacement);
  return hidden;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

export function debugWorks(works: readonly Work[], known: readonly string[] = []): DebugWork[] {
  const hide = (text: string) => hideSecrets(text, known);
  return [...works]
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .slice(0, MAX_DEBUG_WORKS)
    .map((work) => ({
      id: work.id,
      title: hide(work.title),
      kind: work.kind,
      state: work.state,
      steps: work.steps,
      total: work.total,
      recentSteps: work.recentSteps.map(hide),
      startedAt: work.startedAt,
      endedAt: work.endedAt,
      task: clip(hide(work.task), MAX_TASK_SHOWN),
      report: clip(hide(work.report), MAX_REPORT_SHOWN),
    }));
}
