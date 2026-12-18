import { IFRAME } from './frame-iframe.ts';

const navie = {
  say: (text: string) => parent.postMessage({ [IFRAME.say]: String(text) }, '*'),
};

Object.assign(globalThis, { navie });
