import localStorage from './local-storage.ts';
import noComments from './no-comments.ts';

export default {
  meta: { name: 'jarvish' },
  rules: { 'no-comments': noComments, 'local-storage': localStorage },
};
