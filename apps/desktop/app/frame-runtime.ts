import { FRAMES_BEFORE_MEOW, IFRAME } from './frame-iframe.ts';

const meow = {
  say: (text: string) => parent.postMessage({ [IFRAME.say]: String(text) }, '*'),
};

Object.assign(globalThis, { meow, [FRAMES_BEFORE_MEOW]: meow });
