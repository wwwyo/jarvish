import { posix } from 'node:path';

import { z } from 'zod';

export const MAX_OUTSIDE_COMMANDS = 200;
export const MAX_COMMAND_LENGTH = 2000;
const MAX_PREFIX_WORDS = 3;

const MIXES = /[;&|`<>\r\n]|\$\(/;
const WORD = /^[A-Za-z][A-Za-z0-9._-]*$/;

export const OUTSIDE_RULE = z
  .object({ command: z.string().trim().min(1).max(MAX_COMMAND_LENGTH), more: z.boolean() })
  .strict()
  .refine((rule) => !rule.more || rule.command.split(' ').every((word) => WORD.test(word)));
export type OutsideRule = z.output<typeof OUTSIDE_RULE>;

export function mixesCommands(command: string): boolean {
  return MIXES.test(command);
}

export function ruleAllows(rule: OutsideRule, command: string): boolean {
  const line = command.trim();
  if (!rule.more) return rule.command === line;
  if (mixesCommands(line)) return false;
  const said = line.split(/\s+/);
  return rule.command.split(' ').every((word, index) => said[index] === word);
}

export function rulesFor(command: string): OutsideRule[] {
  const line = command.trim();
  const exact: OutsideRule = { command: line, more: false };
  const rules = OUTSIDE_RULE.safeParse(exact).success ? [exact] : [];
  if (mixesCommands(line)) return rules;
  const words = line.split(/\s+/);
  const leading: string[] = [];
  for (const word of words.slice(0, MAX_PREFIX_WORDS)) {
    if (!WORD.test(word)) break;
    leading.push(word);
  }
  for (let count = leading.length; count > 0; count -= 1) {
    rules.push({ command: leading.slice(0, count).join(' '), more: true });
  }
  return rules;
}

export interface NeverRun {
  what: 'delete-root-or-home' | 'erase-disk' | 'write-disk' | 'format-disk';
}

const DISK_RULES: readonly { what: NeverRun['what']; pattern: RegExp }[] = [
  { what: 'erase-disk', pattern: /\bdiskutil\s+(?:erase\w*|zeroDisk|randomDisk|secureErase|reformat)\b/i },
  { what: 'write-disk', pattern: /\bdd\b[^;&|\n]*\bof=\s*["']?\/dev\// },
  { what: 'format-disk', pattern: /\b(?:mkfs(?:\.\w+)?|newfs_\w+)\b/ },
];

export function neverRun(command: string, home: string): NeverRun | null {
  if (deletesRootOrHome(command, home)) return { what: 'delete-root-or-home' };
  const disk = DISK_RULES.find((rule) => rule.pattern.test(command));
  return disk ? { what: disk.what } : null;
}

function deletesRootOrHome(command: string, home: string): boolean {
  const kept = new Set(['/', posix.normalize(home), '/Users']);
  return command.split(/[;&|\n]+/).some((part) => {
    const words = part.trim().split(/\s+/).map(unquote);
    const at = words.findIndex((word) => word === 'rm' || word.endsWith('/rm'));
    if (at < 0) return false;
    return words.slice(at + 1).some((word) => word !== '' && !word.startsWith('-') && wholeFolder(word, home, kept));
  });
}

function wholeFolder(word: string, home: string, kept: ReadonlySet<string>): boolean {
  const user = posix.basename(home);
  const path = word
    .replace(/^~(?=\/|$)/, home)
    .replace(/\$\{?HOME\}?/g, home)
    .replace(/\$\{?USER\}?/g, user)
    .replace(/(?:\/\*)+$/, '/')
    .replace(/^\*$/, '.');
  const normal = posix.normalize(path);
  if (!normal.startsWith('/')) return /^\.{1,2}(?:\/\.\.)*\/?$/.test(normal);
  return kept.has(normal.length > 1 ? normal.replace(/\/+$/, '') : normal);
}

function unquote(word: string): string {
  return word.replace(/["']/g, '');
}
