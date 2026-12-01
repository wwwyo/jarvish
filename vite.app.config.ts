// The desktop app's page (app/), built for Tauri (src-tauri/). The visual runtime is built first into
// dist/visual-runtime and served from the same origin as the page (pnpm app:build).
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'app',
  publicDir: '../dist/visual-runtime',
  plugins: [react()],
  build: { outDir: '../dist/app', emptyOutDir: true },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  clearScreen: false,
});
