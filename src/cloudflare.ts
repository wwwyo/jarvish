// Worker のトップレベルに出すもの。名前付き export が Worker の export になる。
// 足した Durable Object は wrangler.jsonc の binding と migration にも書く。

// Cloudflare Computer（src/sandboxes/cloudflare-computer.ts）のシェルが、作業場へ戻ってくるための口。
// Cloudflare は Worker の入口から export された class にしか loopback を作らないので、ここで出す。
export { WorkspaceServiceProxy } from '@cloudflare/computer';
export { JarvisSettings } from './settings/store.ts';
