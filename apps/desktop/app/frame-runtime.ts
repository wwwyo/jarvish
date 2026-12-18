import { EARLIER_FRAME_NAMES, IFRAME } from './frame-iframe.ts';

const navie = {
  say: (text: string) => parent.postMessage({ [IFRAME.say]: String(text) }, '*'),
};

Object.assign(globalThis, { navie }, Object.fromEntries(EARLIER_FRAME_NAMES.map((name) => [name, navie])));
