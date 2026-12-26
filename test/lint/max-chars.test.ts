import { describe, expect, it } from 'vitest';

import { markdownProblems } from './lint.ts';

const FULL = 'あ'.repeat(2000);

function counted(markdown: string): number {
  const [problem] = markdownProblems(`${FULL}\n\n${markdown}\n`, 'README.md');
  return problem === undefined ? 0 : Number.parseInt(problem, 10) - 2000;
}

describe('a Markdown file agents read', () => {
  it('holds at most 2,000 characters', () => {
    expect(markdownProblems(FULL, 'README.md')).toEqual([]);
    expect(markdownProblems(`${FULL}あ`, 'README.md')).toEqual([expect.stringMatching(/^2001 characters/)]);
  });

  it('leaves out the frontmatter', () => {
    const skill = `---\nname: probe\ndescription: ${'あ'.repeat(100)}\n---\n\n${FULL}`;
    expect(markdownProblems(skill, '.agents/skills/probe/SKILL.md')).toEqual([]);
  });

  it.each(['README.md', 'AGENTS.md', 'apps/server/AGENTS.md', '.agents/skills/ui-sdk/SKILL.md'])(
    'is checked at %s',
    (filename) => {
      expect(markdownProblems(`${FULL}あ`, filename)).toHaveLength(1);
    },
  );

  it.each([
    ['a half-width character as half', 'いろ ab `cd`', 4],
    ['the words of a link but not its address', '[設計](https://example.com/long/path.md)', 2],
    ['the text after an address', '見る https://example.com/a/b。次', 4],
    [
      'the words of headings, lists and tables but not their marks',
      '## 題\n\n- **太字**\n\n| 左 |\n| --- |\n| 上 |',
      5,
    ],
    ['no code block', '前\n\n```ts\nconst a = 1;\n```\n\n後', 2],
    ['no HTML', '<!-- memo -->\n\n本文', 2],
  ])('counts %s', (_, markdown, count) => {
    expect(counted(markdown)).toBe(count);
  });
});
