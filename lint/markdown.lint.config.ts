import markdown from '@eslint/markdown';

import maxChars from './max-chars.ts';

export default [
  {
    files: ['**/README.md', '**/AGENTS.md', '.agents/skills/**/*.md'],
    plugins: { markdown, jarvish: { rules: { 'max-chars': maxChars } } },
    language: 'markdown/gfm',
    languageOptions: { frontmatter: 'yaml' },
    rules: { 'jarvish/max-chars': 'error' },
  },
];
