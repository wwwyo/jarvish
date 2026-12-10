import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { syncSkills } from '../../wrapper/extensions.ts';
import {
  parseSkillFile,
  placeShippedSkills,
  SHIPPED_SKILL_NAMES,
  shippedSkills,
} from '../../wrapper/shipped-skills.ts';
import { Store } from '../../wrapper/store.ts';

const root = join(import.meta.dirname, '..', '..');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function store(): Store {
  return new Store(join(tempDir('jarvis-shipped-'), 'jarvis.sqlite'));
}

const v1 = { name: 'ui-sdk', description: 'UI SDK', body: 'version 1' };
const v2 = { name: 'ui-sdk', description: 'UI SDK', body: 'version 2' };

describe('shipped skills', () => {
  it('reads each shipped skill from .agents/skills', () => {
    const skills = shippedSkills();
    expect(skills.map((skill) => skill.name)).toEqual([...SHIPPED_SKILL_NAMES]);
    for (const skill of skills) {
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.body).not.toMatch(/^---/);
    }
  });

  it('keeps the ui-sdk skill on the installed version and on every component a visual has', () => {
    const ui = shippedSkills().find((skill) => skill.name === 'ui-sdk');
    if (!ui) throw new Error('no ui-sdk skill');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const version = pkg.dependencies['@ui-sdk/web'];
    expect(pkg.dependencies['@ui-sdk/core']).toBe(version);
    expect(pkg.dependencies['@ui-sdk/react']).toBe(version);
    expect(ui.description).toContain(`version ${version}`);
    expect(ui.body).toContain(`**${version}**`);

    const runtime = readFileSync(join(root, 'app', 'visual-runtime.ts'), 'utf8');
    const entries = [...runtime.matchAll(/import '@ui-sdk\/web\/([a-z-]+)'/g)].map((match) => match[1]);
    expect(entries.length).toBeGreaterThan(10);
    for (const entry of entries) expect(ui.body).toContain(`\`@ui-sdk/web/${entry}\``);
  });

  it('reads a header written either way', () => {
    expect(parseSkillFile('---\nname: a\ndescription: "When: x"\n---\n\nBody\n')).toEqual({
      name: 'a',
      description: 'When: x',
      body: 'Body',
    });
    expect(parseSkillFile('---\nname: a\ndescription: plain words\n---\nBody')?.description).toBe('plain words');
    expect(parseSkillFile('---\nname: a\n---\nBody')).toBeNull();
    expect(parseSkillFile('no header')).toBeNull();
  });

  it('leaves out a missing file', () => {
    expect(shippedSkills(tempDir('jarvis-shipped-'))).toEqual([]);
  });

  it('puts the shipped skills with the owner’s on the first start, beside what they added', () => {
    const s = store();
    s.setSkill({ name: 'weekly-report', description: '週報', body: '本文' });
    placeShippedSkills(s);
    expect(s.extensions().skills.map((skill) => skill.name)).toEqual(['weekly-report', ...SHIPPED_SKILL_NAMES]);

    const folder = tempDir('jarvis-skills-');
    syncSkills(folder, s.extensions().skills);
    expect(readFileSync(join(folder, 'ui-sdk', 'SKILL.md'), 'utf8')).toContain('@ui-sdk/web');
  });

  it('follows a new shipped copy while the owner has not rewritten it', () => {
    const s = store();
    placeShippedSkills(s, [v1]);
    placeShippedSkills(s, [v1]);
    expect(s.extensions().skills).toEqual([v1]);
    placeShippedSkills(s, [v2]);
    expect(s.extensions().skills).toEqual([v2]);
  });

  it('keeps the owner’s rewrite through a new shipped copy', () => {
    const s = store();
    placeShippedSkills(s, [v1]);
    const mine = { name: 'ui-sdk', description: 'mine', body: 'my own' };
    s.setSkill(mine);
    placeShippedSkills(s, [v2]);
    expect(s.extensions().skills).toEqual([mine]);
  });

  it('does not put back a skill the owner removed', () => {
    const s = store();
    placeShippedSkills(s, [v1]);
    expect(s.removeSkill('ui-sdk')).toBe(true);
    placeShippedSkills(s, [v1]);
    placeShippedSkills(s, [v2]);
    expect(s.extensions().skills).toEqual([]);
  });

  it('takes away a skill no longer shipped while the owner has not rewritten it', () => {
    const s = store();
    placeShippedSkills(s, [v1]);
    placeShippedSkills(s, [], []);
    expect(s.extensions().skills).toEqual([]);
    placeShippedSkills(s, [v1]);
    expect(s.extensions().skills).toEqual([v1]);
  });

  it('keeps a skill still shipped when its copy could not be read', () => {
    const s = store();
    placeShippedSkills(s, [v1]);
    placeShippedSkills(s, []);
    expect(s.extensions().skills).toEqual([v1]);
    expect(s.removeSkill('ui-sdk')).toBe(true);
    placeShippedSkills(s, [v1]);
    expect(s.extensions().skills).toEqual([]);
  });

  it('keeps the owner’s rewrite of a skill no longer shipped', () => {
    const s = store();
    placeShippedSkills(s, [v1]);
    const mine = { name: 'ui-sdk', description: 'mine', body: 'my own' };
    s.setSkill(mine);
    placeShippedSkills(s, [], []);
    expect(s.extensions().skills).toEqual([mine]);
  });

  it('leaves a skill of the same name the owner already kept', () => {
    const s = store();
    const mine = { name: 'ui-sdk', description: 'mine', body: 'my own' };
    s.setSkill(mine);
    placeShippedSkills(s, [v1]);
    placeShippedSkills(s, [v2]);
    expect(s.extensions().skills).toEqual([mine]);
  });
});
