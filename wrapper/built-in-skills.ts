// The skills Jarvis always has, as part of Jarvis itself: kept once, in this repository's .agents/skills (where
// coding agents working on this repository read them too), and handed to the harness at every start. They are not
// the owner's to add or remove, are not listed with what the owner added, and no added skill can take their names.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Skill } from './extensions.ts';

/** The skills under .agents/skills that are part of Jarvis; the others there are only for working on this repository. */
export const BUILT_IN_SKILL_NAMES: readonly string[] = ['ui-sdk'];

const SKILLS_DIR = fileURLToPath(new URL('../.agents/skills/', import.meta.url));

export function isBuiltInSkill(name: string): boolean {
  return BUILT_IN_SKILL_NAMES.includes(name);
}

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

/** The built-in skills, read afresh from their files; one that cannot be read is left out with a warning. */
export function builtInSkills(dir: string = SKILLS_DIR): Skill[] {
  const skills: Skill[] = [];
  for (const name of BUILT_IN_SKILL_NAMES) {
    let skill: Skill | null = null;
    try {
      skill = parseSkillFile(readFileSync(join(dir, name, 'SKILL.md'), 'utf8'));
    } catch (error) {
      console.warn(`[jarvis] could not read the built-in ${name} skill:`, (error as Error).message);
      continue;
    }
    if (skill?.name !== name) {
      console.warn(`[jarvis] the built-in ${name} skill's SKILL.md has no matching name and description`);
      continue;
    }
    skills.push(skill);
  }
  return skills;
}

/** The skills a harness starts with: the built-in ones, then those the owner added (none can take a built-in name). */
export function withBuiltInSkills(added: readonly Skill[], builtIn: readonly Skill[] = builtInSkills()): Skill[] {
  return [...builtIn, ...added.filter((skill) => !isBuiltInSkill(skill.name))];
}
