// The runtime put into every visual's frame (app/visual-runtime.ts): one classic script and its CSS.
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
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
