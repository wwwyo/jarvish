import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist/frame-runtime',
    minify: true,
    emptyOutDir: true,
    lib: {
      entry: 'app/frame-runtime.ts',
      formats: ['iife'],
      name: 'NavieFrameRuntime',
      fileName: () => 'frame-runtime.js',
    },
  },
});
