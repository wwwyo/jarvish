import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BUILT_IN_SKILL_NAMES,
  builtInSkills,
  parseSkillFile,
  withBuiltInSkills,
} from '../../wrapper/built-in-skills.ts';
import { syncSkills } from '../../wrapper/extensions.ts';

const root = join(import.meta.dirname, '..', '..');

describe('built-in skills', () => {
  it('reads each built-in skill from .agents/skills', () => {
    const skills = builtInSkills();
    expect(skills.map((skill) => skill.name)).toEqual([...BUILT_IN_SKILL_NAMES]);
    for (const skill of skills) {
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.body).not.toMatch(/^---/);
    }
  });

  it('keeps the ui-sdk skill on the installed version and on every component a visual has', () => {
    const ui = builtInSkills().find((skill) => skill.name === 'ui-sdk');
    if (!ui) throw new Error('no ui-sdk skill');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const version = pkg.dependencies['@ui-sdk/react'];
    expect(pkg.dependencies['@ui-sdk/core']).toBe(version);
    expect(ui.description).toContain(`version ${version}`);
    expect(ui.body).toContain(`**${version}**`);

    const runtime = readFileSync(join(root, 'app', 'visual-runtime.ts'), 'utf8');
    const entries = [...runtime.matchAll(/from '@ui-sdk\/react\/([a-z-]+)'/g)].map((match) => match[1]);
    expect(entries.length).toBeGreaterThan(10);
    for (const entry of entries) expect(ui.body).toContain(`\`@ui-sdk/react/${entry}\``);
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
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-built-in-'));
    try {
      expect(builtInSkills(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('comes first and keeps its name from added skills, and stays through every sync', () => {
    const builtIn = [{ name: 'ui-sdk', description: 'UI SDK', body: 'built in' }];
    const added = [
      { name: 'ui-sdk', description: 'mine', body: 'added' },
      { name: 'weekly-report', description: '週報', body: '本文' },
    ];
    const skills = withBuiltInSkills(added, builtIn);
    expect(skills.map((skill) => [skill.name, skill.body])).toEqual([
      ['ui-sdk', 'built in'],
      ['weekly-report', '本文'],
    ]);

    const folder = mkdtempSync(join(tmpdir(), 'jarvis-skills-'));
    try {
      syncSkills(folder, skills);
      syncSkills(folder, withBuiltInSkills([], builtIn));
      expect(readFileSync(join(folder, 'ui-sdk', 'SKILL.md'), 'utf8')).toContain('built in');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
