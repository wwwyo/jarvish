<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/logo/jarvish-logo-dark.svg">
    <img src="../assets/logo/jarvish-logo.svg" alt="jarvish" height="56">
  </picture>
</h1>

[![CI](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml/badge.svg)](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE) · [English](../README.md)

Jarvis は、ひとりの持ち主のための個人の AI。このリポジトリは、その最初の一歩として、文字で話しかけると文字と UI の部品で返すところまでを持つ。

- 構想の正本: https://claude.ai/artifact/77gzGQQeDPhHtRPYKnjAUV
- 設計のまとめ: [wwwyo/me の ideas/jarvis.md](https://github.com/wwwyo/me/blob/main/ideas/jarvis.md)

いまできること:

- **話して UI で返ってくる 💬**: 画面で文字を送ると、Jarvis が文章と部品（選択肢のボタン・メーター・リスト）で返す。ボタンを押すと、その文字が返事として届く
- **設定を MCP で変えられる 🔧**: 使うモデル・考える深さ・追加の指示を、MCP の tool で読み書きできる。Jarvis 自身も同じ tool で自分の設定を変える
- **本人だけが入れる 🔒**: `jarvish.wwwyo.dev` は Cloudflare Access の背後に置く前提で、Worker も Access の JWT を検証する

まだ無いもの: 音声、記憶（差し込み口だけある）、外部の MCP への接続、本番へのデプロイ。

> 英語の [README](../README.md) が正本で、これはその日本語訳。直すときは両方を同じ変更で直す。

## 使い始める（手元）

[mise](https://mise.jdx.dev/) で node と pnpm を入れる。

```bash
mise install
pnpm install
cp .dev.vars.example .dev.vars   # ANTHROPIC_API_KEY を自分で書き入れる
pnpm dev                         # http://localhost:5173
```

画面で話しかけて返事が来れば動いている。会話は URL の `?c=<名前>` で分けられる（既定は `main`）。

```bash
pnpm check       # Biome の lint と format の検査（直すのは pnpm format）
pnpm typecheck   # wrangler types で Env の型を作ってから tsc
pnpm test        # Vitest の単体テスト（test/）
pnpm build       # dist/ に Worker と画面を出力
pnpm test:e2e    # ブラウザのテスト（tests/）。下を参照
```

`pnpm test:e2e` は `vite dev` に対して [e2e](https://e2e.tester.army) を走らせる。環境に `OPENCODE_API_KEY` と `OPENCODE_E2E_MODEL`（本人は mise + age に置いている）と Playwright の Chromium（`pnpm exec playwright install chromium`）が要る。CI では走らせない。

## 仕組み

```
ブラウザ（web/） ──/agents/jarvis/<会話>──▶ Worker（src/app.ts） ──▶ Jarvis（src/agents/jarvis.ts, Flue の Durable Object）
                 ──/mcp─────────────────▶ 設定の MCP（src/mcp/server.ts） ──▶ JarvisSettings（src/settings/store.ts, Durable Object）
```

- **モデルの差し替え**: 既定は [src/settings/models.ts](../src/settings/models.ts) の `DEFAULT_MODEL`（`anthropic/claude-opus-5-5`）。使える provider は同じファイルの `PROVIDERS`（anthropic・openai・google）で、[flue.config.ts](../flue.config.ts) がこれを読む。動いている Jarvis のモデルは、MCP の `update_settings` で `model` を変える。変更は次のメッセージから効く（外から変えた場合は、その次のメッセージから）
- **設定を MCP で変える**: `/mcp`（Streamable HTTP、stateless）に `get_settings`・`list_models`・`update_settings` がある。設定は Worker 全体で 1 つで、Durable Object `JarvisSettings` が持つ。Jarvis は同じ MCP server をネットワークを通さず Worker の中で呼ぶので、外から変えても Jarvis が自分で変えても同じ値を見る
- **記憶の差し込み口**: [src/memory/use-memory.ts](../src/memory/use-memory.ts) の `memory` を、[src/memory/port.ts](../src/memory/port.ts) の `MemoryPort` を満たす実装に差し替える。`recall()` が返した文章は指示として Jarvis に渡り、`connection` を持たせればその MCP の tool も使える。記憶そのものは別リポジトリ（[seahorse](https://github.com/wwwyo/seahorse)）で作る
- **作業場（Cloudflare Computer）**: Jarvis は会話ごとに `/workspace` を持ち、Flue の標準の `bash`・`grep`・`glob`・`read`・`write`・`edit` で使う。ファイルは会話の Durable Object の SQLite に残る（約 10 GB まで）。シェルは [`@cloudflare/computer`](https://github.com/cloudflare/computer) の just-bash（JavaScript）で、Worker Loader が作る Dynamic Worker の中で動く。native のコマンド・npm・外への通信はない。つなぎは [src/sandboxes/cloudflare-computer.ts](../src/sandboxes/cloudflare-computer.ts)（Flue の blueprint `sandbox/cloudflare-computer@1` そのまま）と、[src/cloudflare.ts](../src/cloudflare.ts) の `WorkspaceServiceProxy`、[src/agents/jarvis.ts](../src/agents/jarvis.ts) の `useSandbox` と `cloudflare` の re-export。`@cloudflare/computer` は Cloudflare の early preview で、Linux のコンテナ（Cloudflare Sandbox）はまだ入れていない
- **UI の部品**: Jarvis は `show_ui` tool で部品を出し、画面（[web/Blocks.tsx](../web/Blocks.tsx)）が [vercel-labs/ui](https://github.com/vercel-labs/ui)（`@ui-sdk/react`）で描く。部品の形は [src/ui/blocks.ts](../src/ui/blocks.ts) が決める

## 秘密の値

値はリポジトリに書かない。本人が入れる。

| 名前 | 要るとき | 本番 | 手元 |
| --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | 既定のモデル（Claude）を使うとき | `pnpm exec wrangler secret put ANTHROPIC_API_KEY` | `.dev.vars` |
| `OPENAI_API_KEY` | openai のモデルに切り替えるとき | `pnpm exec wrangler secret put OPENAI_API_KEY` | `.dev.vars` |
| `GEMINI_API_KEY` | google のモデルに切り替えるとき | `pnpm exec wrangler secret put GEMINI_API_KEY` | `.dev.vars` |

`.dev.vars` は gitignore 済み。key の無い provider のモデルに切り替えると、そのメッセージは失敗する。

## 公開するとき（まだしていない）

デプロイと DNS はまだしていない。[wrangler.jsonc](../wrangler.jsonc) にドメイン `jarvish.wwwyo.dev` と Access の team domain を書いただけ。公開するときは、Mac で次の順に行う。

1. Cloudflare Access の self-hosted application を作る（apps.wwwyo.dev と同じ作り方）。policy は reusable policy「Cloudflare account members」を使う

   ```bash
   cf zero-trust access applications create --body '{
     "name": "jarvish",
     "type": "self_hosted",
     "domain": "jarvish.wwwyo.dev",
     "destinations": [{ "type": "public", "uri": "jarvish.wwwyo.dev" }],
     "policies": [{ "id": "<Cloudflare account members の policy id>", "precedence": 1 }],
     "session_duration": "24h",
     "app_launcher_visible": false
   }'
   ```

2. 返ってきた `aud` を [wrangler.jsonc](../wrangler.jsonc) の `vars.ACCESS_AUD` に書いて commit する。空のままだと Worker は `/agents/*` と `/mcp` へのリクエストをすべて 403 で断る（画面そのものは開く）
3. `ANTHROPIC_API_KEY` を `wrangler secret put` で入れる
4. Worker Loader（beta）がアカウントで使えるか確かめる。作業場のシェルが使う。使えないと作業場が動かない
5. `pnpm build && pnpm exec wrangler deploy --dry-run` で確かめてから、`pnpm exec wrangler deploy` でデプロイする（custom domain の DNS は deploy が作る）

`/mcp` も Access の背後にあるので、ブラウザ以外（Claude などの MCP client）から設定を変えるには Access の service token が要る。これはまだ用意していない。

## ライセンス

[MIT](../LICENSE)。ロゴのワードマークは [Inter](https://github.com/rsms/inter) の字形をアウトライン化したもので、[SIL Open Font License](../assets/logo/OFL-Inter.txt) に従う。
