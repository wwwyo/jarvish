import { defineConfig } from 'vitest/config';

// Unit tests run in Node against the modules that do not touch Cloudflare bindings.
// The browser flow is covered by the e2e suite in tests/ (pnpm test:e2e).
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
});
