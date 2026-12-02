// The desktop app's pages (app/), built for Tauri (src-tauri/): the panel (index.html) and the window for UI
// pieces and visuals (canvas.html). The visual runtime is built first into
// dist/visual-runtime and served from the same origin as the page (pnpm app:build).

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
      input: {
        index: fileURLToPath(new URL('app/index.html', import.meta.url)),
        canvas: fileURLToPath(new URL('app/canvas.html', import.meta.url)),
      },
    },
  },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  clearScreen: false,
});
