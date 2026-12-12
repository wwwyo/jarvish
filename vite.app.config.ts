import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const CANVAS_FONTS = fileURLToPath(new URL('node_modules/@excalidraw/excalidraw/dist/prod/fonts', import.meta.url));

function canvasFonts(): Plugin {
  return {
    name: 'canvas-fonts',
    configureServer(server) {
      server.middlewares.use('/fonts', (req, res, next) => {
        const file = normalize(join(CANVAS_FONTS, decodeURIComponent((req.url ?? '').split('?')[0] ?? '')));
        if (!file.startsWith(CANVAS_FONTS) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('content-type', 'font/woff2');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(CANVAS_FONTS, fileURLToPath(new URL('dist/app/fonts', import.meta.url)), { recursive: true });
    },
  };
}

export default defineConfig({
  root: 'app',
  publicDir: '../dist/frame-runtime',
  plugins: [react(), canvasFonts()],
  build: {
    outDir: '../dist/app',
    emptyOutDir: true,
    rollupOptions: {
      /* oxlint-disable jarvish/no-comments */
      // @ui-sdk/react marks its files "use client". Jarvis has no Server Components, so the bundle losing that
      // directive changes nothing: only that warning, and only for @ui-sdk, is dropped. Every other one shows.
      /* oxlint-enable jarvish/no-comments */
      onwarn(warning, warn) {
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && /[\\/]node_modules[\\/]@ui-sdk[\\/]/.test(warning.id ?? '')) {
          return;
        }
        warn(warning);
      },
      input: {
        index: fileURLToPath(new URL('app/index.html', import.meta.url)),
        space: fileURLToPath(new URL('app/space.html', import.meta.url)),
        settings: fileURLToPath(new URL('app/settings.html', import.meta.url)),
        actions: fileURLToPath(new URL('app/actions.html', import.meta.url)),
        spaces: fileURLToPath(new URL('app/spaces.html', import.meta.url)),
        context: fileURLToPath(new URL('app/context.html', import.meta.url)),
        eval: fileURLToPath(new URL('app/eval.html', import.meta.url)),
      },
    },
  },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  clearScreen: false,
});
