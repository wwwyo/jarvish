import localStorage from './local-storage.ts';
import noComments from './no-comments.ts';
import workspaceImports from './workspace-imports.ts';

export default {
  meta: { name: 'jarvish' },
  rules: { 'no-comments': noComments, 'local-storage': localStorage, 'workspace-imports': workspaceImports },
};
