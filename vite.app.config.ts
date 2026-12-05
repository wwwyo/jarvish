// The desktop app's pages (app/), built for Tauri (src-tauri/): the panel (index.html), a subject's window for UI
// pieces and visuals (canvas.html, one per subject), the window for what Jarvis asks (ask.html), the settings
// window (settings.html), the context window (context.html) and debug mode's transcription test (eval.html). The
// visual runtime is built first into dist/visual-runtime and served from the same origin as the page
// (bun run app:build).

import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'app',
  publicDir: '../dist/visual-runtime',
  plugins: [react()],
  build: {
    outDir: '../dist/app',
    emptyOutDir: true,
    rollupOptions: {
      // @ui-sdk/react marks its files "use client". Jarvis has no Server Components, so the bundle losing that
      // directive changes nothing: only that warning, and only for @ui-sdk, is dropped. Every other one shows.
      onwarn(warning, warn) {
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && /[\\/]node_modules[\\/]@ui-sdk[\\/]/.test(warning.id ?? '')) {
          return;
        }
        warn(warning);
      },
      input: {
        index: fileURLToPath(new URL('app/index.html', import.meta.url)),
        canvas: fileURLToPath(new URL('app/canvas.html', import.meta.url)),
        settings: fileURLToPath(new URL('app/settings.html', import.meta.url)),
        ask: fileURLToPath(new URL('app/ask.html', import.meta.url)),
        context: fileURLToPath(new URL('app/context.html', import.meta.url)),
        eval: fileURLToPath(new URL('app/eval.html', import.meta.url)),
      },
    },
  },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  clearScreen: false,
});
