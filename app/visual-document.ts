// The document a visual's frame shows: the runtime (React, htm, UI SDK) and the visual Jarvis wrote.

// The same rules as the frame's own header, written into the document too.
const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; " +
  "font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'; " +
  "webrtc 'block'";

// What the policy does not cover, turned off before anything else runs: WebRTC (its ICE and STUN/TURN
// traffic is outside connect-src) and windows a nested frame would bring with fresh copies of it. This makes
// the way out harder, not impossible; the frame is no stronger a wall than the browser engine under it.
const LOCKDOWN = `(()=>{const off=(o,k,d)=>{try{Object.defineProperty(o,k,{...d,configurable:false})}catch{}};
for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate','RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'])off(window,k,{value:undefined,writable:false});
for(const n of ['HTMLIFrameElement','HTMLFrameElement','HTMLObjectElement','HTMLEmbedElement']){const C=window[n];if(C)for(const p of ['contentWindow','contentDocument'])off(C.prototype,p,{get(){return null}})}
if(navigator.mediaDevices)off(navigator,'mediaDevices',{value:undefined,writable:false});
new MutationObserver((records)=>{for(const r of records)for(const node of r.addedNodes)if(node.nodeType===1){for(const el of [node,...node.querySelectorAll('iframe,frame,object,embed')])if(/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(el.nodeName))el.remove()}}).observe(document,{childList:true,subtree:true})})()`;

let runtime: Promise<{ js: string; css: string }> | null = null;

/** The runtime is part of the app; it is read once and written into each frame. */
export function loadRuntime(): Promise<{ js: string; css: string }> {
  runtime ??= Promise.all([
    fetch('/visual-runtime.js').then((r) => (r.ok ? r.text() : '')),
    fetch('/visual-runtime.css').then((r) => (r.ok ? r.text() : '')),
  ]).then(([js, css]) => ({ js, css }));
  return runtime;
}

export function frameDocument(html: string, js: string, css: string): string {
  const inline = (text: string, tag: string) => text.replace(new RegExp(`</${tag}`, 'gi'), `<\\/${tag}`);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<script>${LOCKDOWN}</script>
<style>${inline(css, 'style')}</style>
<style>:root{color-scheme:light dark;font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif}body{margin:0;padding:8px}</style>
<script>${inline(js, 'script')}</script>
<script>new ResizeObserver(()=>parent.postMessage({jarvisVisualHeight:document.documentElement.scrollHeight},'*')).observe(document.documentElement)</script>
</head><body>${html}</body></html>`;
}
