// flue.config.ts が受け付けるのは target / app / db / cloudflare / agents / providers / tracing。
// 会話は各 agent の Durable Object の SQLite に入るので、db は書かない（Cloudflare では db.ts は拒否される）。
import { defineConfig } from '@flue/runtime/config';
import { PROVIDERS } from './src/settings/models.ts';

export default defineConfig({
  target: 'cloudflare',
  // 同梱する provider。ここに無い provider のモデルは設定で選べない（src/settings/models.ts が SSOT）。
  providers: [...PROVIDERS],
});
