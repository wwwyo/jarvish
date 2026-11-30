# jarvish

Jarvis（ひとりの持ち主のための個人の AI）の本体。構想の正本は https://claude.ai/artifact/77gzGQQeDPhHtRPYKnjAUV 、設計のまとめは wwwyo/me の `ideas/jarvis.md`。仕組みと秘密の置き場は [README.md](README.md) が正本。

## Story

持ち主が、思いついたことを Jarvis に話しかけ、返ってきた答えと部品で次の行動を決める。

Core actions:
- 文字で話しかけ、文章と UI の部品で返事を受け取る — 日次・複数回
- Jarvis の設定（モデル・考える深さ・追加の指示）を、自分で、または Jarvis に頼んで変える — 不定期

## ディレクトリ構造

```
jarvish/
├── src/                 Worker（Flue on Cloudflare Workers）
│   ├── app.ts           HTTP の入口。Access の検証、/agents/jarvis/*、/mcp
│   ├── agents/jarvis.ts Jarvis 本体（'use agent'）
│   ├── settings/        設定の型・使えるモデル・保存先（Durable Object JarvisSettings）
│   ├── mcp/server.ts    設定を読み書きする MCP server
│   ├── memory/          記憶の差し込み口（いまは何もつながない）
│   ├── sandboxes/       作業場（Cloudflare Computer、Flue の blueprint そのまま）
│   ├── ui/blocks.ts     show_ui tool が出す部品の形
│   └── cloudflare.ts    Worker の追加 export（JarvisSettings）
├── web/                 チャットの画面（React + @ui-sdk/react）
└── docs/                共有文書（prd/・adr/ は必要になったら作る）
```

## セットアップ

ツールは mise で管理している。

```bash
mise install
pnpm install
cp .dev.vars.example .dev.vars   # 値は本人が入れる
pnpm dev
pnpm typecheck
pnpm build
```

- 依存は exact pin と cooldown 7 日（`pnpm-workspace.yaml` の `saveExact`・`minimumReleaseAge`）。pnpm 11 は `.npmrc` のこれらを読まない
- postinstall を許すのは `allowBuilds` の esbuild・workerd だけ
- `worker-configuration.d.ts` は `wrangler types` の生成物で gitignore している。wrangler.jsonc を変えたら `pnpm typecheck` で作り直す

## 規約

- **秘密の値を扱わない。** リポジトリ・ログ・ツールの応答に key を出さない。置き場所（`.dev.vars`・`wrangler secret`）と名前だけを書く
- **デプロイと DNS・Access の変更は本人が Mac で行う。** agent は手順を書くまでにする（README の「公開するとき」）
- **Access の検証を外さない。** `src/app.ts` は `import.meta.env.DEV` のときだけ検証を省く。`ACCESS_AUD` が空なら全部断る（fail closed）
- **記憶の実装はこの repo に入れない。** 別リポジトリで作り、`src/memory/use-memory.ts` の `memory` を差し替えるだけにする
- **外部の MCP にはまだつながない。** つなぐのは持ち主が決めてから
- **モデルを足すときは provider と catalog を揃える。** `src/settings/models.ts` の `PROVIDERS` と `CATALOGS` に足し、README の秘密の表も直す
- Durable Object のクラス名（`FlueJarvisAgent`・`JarvisSettings`）と wrangler.jsonc の migration を変えない。変えると保存済みの会話と設定を失う

## 技術スタック

- TypeScript、[Flue](https://github.com/withastro/flue) 2.3（`@flue/runtime`・`@flue/vite`・`@flue/react`）、Cloudflare Workers・Durable Objects、Hono
- 画面: React 19、[vercel-labs/ui](https://github.com/vercel-labs/ui)（`@ui-sdk/react`・`@ui-sdk/core`）、Vite 8 + `@cloudflare/vite-plugin`
- MCP: `@modelcontextprotocol/sdk`（Streamable HTTP、stateless・JSON 応答）、入力 schema は zod。Flue の tool の入力は valibot

## Skills

- Flue の API は `node_modules/@flue/cli/docs/` が版に合った正本（`pnpm exec flue docs` でも引ける）。記憶に頼らず読む
- ui-sdk の部品は `node_modules/@ui-sdk/react/` の型定義を読む（beta なので版で変わる）
