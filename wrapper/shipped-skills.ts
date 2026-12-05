// The skills Jarvis ships with. Each is kept once, in this repository's .agents/skills (where coding agents working
// on this repository read it too), and placed in the owner's skills, beside the ones they add: listed in the
// settings window, handed to Claude Code and Pi like any other, and theirs to remove or rewrite. It is placed on
// the first start that ships it (a new install, or an update of one that had it built in), and follows the copy a
// new version ships for as long as the owner has not rewritten it. Once removed, it is not put back.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from './bundled.ts';
import { type Skill, skillFile } from './extensions.ts';

/** The skills under .agents/skills that Jarvis ships; the others there are only for working on this repository. */
export const SHIPPED_SKILL_NAMES: readonly string[] = ['ui-sdk', 'jarvis-screen', 'jarvis-mac', 'jarvis-settings'];

const SKILLS_DIR = join(ROOT, '.agents', 'skills');

/** The setting that keeps, per shipped skill, the copy last placed (its SHA-256), so an update knows what it placed. */
const PLACED_KEY = 'skills-shipped';

/** A SKILL.md's name, description and body; null when its header has no name or description. */
export function parseSkillFile(text: string): Skill | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return null;
  const [, header = '', body = ''] = match;
  const field = (key: string): string | null => {
    const line = header.split(/\r?\n/).find((each) => each.startsWith(`${key}:`));
    if (!line) return null;
    const value = line.slice(key.length + 1).trim();
    if (value.startsWith('"')) {
      try {
        return String(JSON.parse(value));
      } catch {
        return null;
      }
    }
    return value.replace(/^'(.*)'$/, '$1') || null;
  };
  const name = field('name');
  const description = field('description');
  if (!name || !description || !body.trim()) return null;
  return { name, description, body: body.trim() };
}

/** The shipped skills, read from their files; one that cannot be read is left out with a warning. */
export function shippedSkills(dir: string = SKILLS_DIR): Skill[] {
  const skills: Skill[] = [];
  for (const name of SHIPPED_SKILL_NAMES) {
    let skill: Skill | null = null;
    try {
      skill = parseSkillFile(readFileSync(join(dir, name, 'SKILL.md'), 'utf8'));
    } catch (error) {
      console.warn(`[jarvis] could not read the shipped ${name} skill:`, (error as Error).message);
      continue;
    }
    if (skill?.name !== name) {
      console.warn(`[jarvis] the shipped ${name} skill's SKILL.md has no matching name and description`);
      continue;
    }
    skills.push(skill);
  }
  return skills;
}

/** Where the owner's skills and settings are kept (the wrapper's Store). */
export interface ShippedSkillsStore {
  extensions(): { skills: Skill[] };
  setSkill(skill: Skill): void;
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

function digest(skill: Skill): string {
  return createHash('sha256').update(skillFile(skill)).digest('hex');
}

function placed(store: ShippedSkillsStore): Record<string, string> {
  try {
    const value = JSON.parse(store.setting(PLACED_KEY) ?? '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * Puts each shipped skill in the owner's skills, at every start. A skill never placed is added, unless the owner
 * already keeps one of that name. One placed before takes the shipped copy while it is still exactly what was
 * placed; one the owner rewrote stays theirs, and one they removed stays removed.
 */
export function placeShippedSkills(store: ShippedSkillsStore, shipped: readonly Skill[] = shippedSkills()): void {
  const record = placed(store);
  const kept = new Map(store.extensions().skills.map((skill) => [skill.name, skill]));
  let changed = false;
  for (const skill of shipped) {
    const now = digest(skill);
    const before = record[skill.name];
    const current = kept.get(skill.name);
    if (before === undefined) {
      if (!current) store.setSkill(skill);
      record[skill.name] = now;
      changed = true;
    } else if (current && before !== now && digest(current) === before) {
      store.setSkill(skill);
      record[skill.name] = now;
      changed = true;
    }
  }
  if (changed) store.setSetting(PLACED_KEY, JSON.stringify(record));
}
