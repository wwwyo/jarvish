export const IFRAME = {
  say: 'navieSay',
} as const;

export const EARLIER_FRAME_NAMES = ['meow', 'jarvis'] as const;

export const MAX_SAY = 200;

export function saidInIframe(data: unknown, activated: boolean): string | null {
  if (!activated || !data || typeof data !== 'object') return null;
  const text = (data as Record<string, unknown>)[IFRAME.say];
  if (typeof text !== 'string') return null;
  const said = text.trim();
  return said.length > 0 && said.length <= MAX_SAY ? said : null;
}
