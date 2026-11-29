// Worker（Flue の agent と app.ts）と、同じ Worker が配る画面（web/）を 1 つの Vite で作る。
// flue() は @cloudflare/vite-plugin より先に置く（逆順はエラーになる）。
// flue の寄与（生成した Worker entry と agent の Durable Object binding）は flueWorkerConfig() が
// メモリ上で wrangler.jsonc に混ぜるので、手書きの wrangler.jsonc は書き換わらない。
import { cloudflare } from '@cloudflare/vite-plugin';
import { flue, flueWorkerConfig } from '@flue/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [flue(), react(), cloudflare({ config: flueWorkerConfig() })],
});
