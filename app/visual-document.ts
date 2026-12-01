// The document a visual's frame shows: the runtime (React, htm, UI SDK) and the visual Jarvis wrote.

// The same rules as the frame's own header, written into the document too.
const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; " +
  "font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'";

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
<style>${inline(css, 'style')}</style>
<style>:root{color-scheme:light dark;font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif}body{margin:0;padding:8px}</style>
<script>${inline(js, 'script')}</script>
<script>new ResizeObserver(()=>parent.postMessage({jarvisVisualHeight:document.documentElement.scrollHeight},'*')).observe(document.documentElement)</script>
</head><body>${html}</body></html>`;
}
