// 設定の置き場。Worker 全体で 1 つの Durable Object（JarvisSettings の 'default'）に持つ。
// 会話ごとではなく Jarvis に 1 つなので、どの会話・どの MCP クライアントから変えても同じ値を見る。
import { DurableObject, env } from 'cloudflare:workers';
import { DEFAULT_SETTINGS, type Settings, type SettingsPatch, settingsPatchSchema, settingsSchema } from './schema.ts';

const KEY = 'settings';

export class JarvisSettings extends DurableObject {
  async read(): Promise<Settings> {
    return parseStored(await this.ctx.storage.get(KEY));
  }

  /** 検証してから書く。返り値は書いたあとの全体。 */
  async update(patch: SettingsPatch): Promise<Settings> {
    const next = settingsSchema.parse({ ...(await this.read()), ...settingsPatchSchema.parse(patch) });
    await this.ctx.storage.put(KEY, next);
    return next;
  }

  async reset(): Promise<Settings> {
    await this.ctx.storage.delete(KEY);
    return DEFAULT_SETTINGS;
  }
}

// 保存済みの値がいまの schema に合わなくなっていたら（モデルがカタログから消えた等）、
// その項目だけ既定に戻す。読めないせいで Jarvis が止まるより、既定で答えるほうがよい。
function parseStored(stored: unknown): Settings {
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  if (stored && typeof stored === 'object') {
    for (const [key, value] of Object.entries(stored)) {
      if (settingsSchema.shape[key as keyof Settings]?.safeParse(value).success) merged[key] = value;
    }
  }
  return settingsSchema.parse(merged);
}

export function settingsStore() {
  // wrangler types は flue が生成する entry を知らず、namespace の型を付けられないのでここで付ける。
  return (env.JARVIS_SETTINGS as DurableObjectNamespace<JarvisSettings>).getByName('default');
}
