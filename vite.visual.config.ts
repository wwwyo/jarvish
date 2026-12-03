// The runtime put into every visual's frame (app/visual-runtime.ts): one classic script and its CSS.
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/visual-runtime',
    minify: true,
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
    },
    lib: {
      entry: 'app/visual-runtime.ts',
      formats: ['iife'],
      name: 'JarvisVisualRuntime',
      fileName: () => 'visual-runtime.js',
      cssFileName: 'visual-runtime',
    },
  },
});
