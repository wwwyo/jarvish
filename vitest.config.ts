import { defineConfig } from 'vitest/config';

// Unit tests run in Node: the wrapper, the app's pure parts and the UI pieces' shape.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
});
