import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist/visual-runtime',
    minify: true,
    emptyOutDir: true,
    lib: {
      entry: 'app/visual-runtime.ts',
      formats: ['iife'],
      name: 'JarvisVisualRuntime',
      fileName: () => 'visual-runtime.js',
      cssFileName: 'visual-runtime',
    },
  },
});
