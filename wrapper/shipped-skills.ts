import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from './bundled.ts';
import { type Skill, skillFile } from './extensions.ts';

export const SHIPPED_SKILL_NAMES: readonly string[] = [
  'ui-sdk',
  'jarvis-screen',
  'jarvis-mac',
  'jarvis-memory',
  'jarvis-settings',
];

const SKILLS_DIR = join(ROOT, '.agents', 'skills');

const PLACED_KEY = 'skills-shipped';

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

export interface ShippedSkillsStore {
  extensions(): { skills: Skill[] };
  setSkill(skill: Skill): void;
  removeSkill(name: string): boolean;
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

export function placeShippedSkills(
  store: ShippedSkillsStore,
  shipped: readonly Skill[] = shippedSkills(),
  declared: readonly string[] = SHIPPED_SKILL_NAMES,
): void {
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
  const stillShipped = new Set([...declared, ...shipped.map((skill) => skill.name)]);
  for (const [name, before] of Object.entries(record)) {
    if (stillShipped.has(name)) continue;
    const current = kept.get(name);
    if (current && digest(current) === before) store.removeSkill(name);
    delete record[name];
    changed = true;
  }
  if (changed) store.setSetting(PLACED_KEY, JSON.stringify(record));
}
