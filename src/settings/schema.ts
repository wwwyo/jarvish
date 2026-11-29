// Jarvis の設定の形。MCP の入力の検証と、Durable Object に保存した値の読み戻しの両方がここを通る。
import { z } from 'zod';
import { DEFAULT_MODEL, isKnownModel } from './models.ts';

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;

export const settingsSchema = z.object({
  /** 'provider/model'。src/settings/models.ts のカタログにあるものだけ。 */
  model: z.string().refine(isKnownModel, { message: 'unknown model. Call list_models for the choices.' }),
  thinkingLevel: z.enum(THINKING_LEVELS),
  /** 本人が足す指示。Jarvis の基本の指示（src/agents/jarvis.ts）の後ろに付く。 */
  instructions: z.string().max(4000),
});

export type Settings = z.infer<typeof settingsSchema>;

export const settingsPatchSchema = settingsSchema.partial();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const DEFAULT_SETTINGS: Settings = {
  model: DEFAULT_MODEL,
  thinkingLevel: 'medium',
  instructions: '',
};
