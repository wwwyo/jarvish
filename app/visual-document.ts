import { VISUAL } from '../src/desktop.ts';

const CSP = VISUAL.csp;

const LOCKDOWN = `(()=>{const off=(o,k,d)=>{try{Object.defineProperty(o,k,{...d,configurable:false})}catch{}};
for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate','RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'])off(window,k,{value:undefined,writable:false});
for(const n of ['HTMLIFrameElement','HTMLFrameElement','HTMLObjectElement','HTMLEmbedElement']){const C=window[n];if(C)for(const p of ['contentWindow','contentDocument'])off(C.prototype,p,{get(){return null}})}
if(navigator.mediaDevices)off(navigator,'mediaDevices',{value:undefined,writable:false});
new MutationObserver((records)=>{for(const r of records)for(const node of r.addedNodes)if(node.nodeType===1){for(const el of [node,...node.querySelectorAll('iframe,frame,object,embed')])if(/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(el.nodeName))el.remove()}}).observe(document,{childList:true,subtree:true})})()`;

let runtime: Promise<{ js: string; css: string }> | null = null;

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
<style>:root{color-scheme:light;color:#1d1d1f;font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif}html{overflow-y:hidden}body{margin:0;padding:2px}h2,h3,h4{font-size:1em;margin:1.2em 0 .5em}</style>
<script>${inline(js, 'script')}</script>
<script>addEventListener('DOMContentLoaded',()=>{const b=document.body,m=getComputedStyle(b),tell=()=>parent.postMessage({jarvisVisualHeight:b.scrollHeight+parseFloat(m.marginTop)+parseFloat(m.marginBottom)},'*');new ResizeObserver(tell).observe(b);tell()})</script>
</head><body>${html}</body></html>`;
}
