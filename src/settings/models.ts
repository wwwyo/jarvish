// Jarvis が使えるモデルの範囲。モデルを差し替えたいときに読む・直すのはこのファイル。
//
// - 既定のモデルは DEFAULT_MODEL。動いている Jarvis のモデルは設定（MCP の update_settings）で変える
// - 新しい provider を足すときは PROVIDERS と CATALOGS に足し、その provider の API key を
//   Worker の secret に入れる（名前は README.md の「秘密」）
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import { GOOGLE_MODELS } from '@earendil-works/pi-ai/providers/google.models';
import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models';

/** flue.config.ts の providers にそのまま渡す。ここに無い provider は build に入らない。 */
export const PROVIDERS = ['anthropic', 'openai', 'google'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export const DEFAULT_MODEL = 'anthropic/claude-opus-5-5';

// flue が同梱する pi-ai のカタログと同じもの。カタログに無い id を設定に入れると、
// 次のメッセージがモデルの解決で失敗して Jarvis が答えられなくなるので、書き込む前に弾く。
const CATALOGS: Record<ProviderId, Record<string, unknown>> = {
  anthropic: ANTHROPIC_MODELS,
  openai: OPENAI_MODELS,
  google: GOOGLE_MODELS,
};

/** 'provider/model' がカタログにあるか。 */
export function isKnownModel(specifier: string): boolean {
  const slash = specifier.indexOf('/');
  if (slash <= 0) return false;
  const provider = specifier.slice(0, slash);
  const model = specifier.slice(slash + 1);
  if (!(PROVIDERS as readonly string[]).includes(provider)) return false;
  return Object.hasOwn(CATALOGS[provider as ProviderId], model);
}

/** 選べるモデルの一覧（MCP の list_models が返す）。 */
export function listModels(): string[] {
  return PROVIDERS.flatMap((provider) => Object.keys(CATALOGS[provider]).map((id) => `${provider}/${id}`));
}
