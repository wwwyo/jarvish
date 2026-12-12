import { describe, expect, it } from 'vitest';

import { iframeDocument } from '../../app/frame-document.ts';

describe("a frame's frame document", () => {
  it('keeps the runtime from closing its own tags and allows no network', () => {
    const doc = iframeDocument('<p>hi</p>', 'a("</script><b>")', 'x{}</style><i>');
    expect(doc).toContain('a("<\\/script><b>")');
    expect(doc).toContain('x{}<\\/style><i>');
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain("default-src 'none'");
    expect(doc.endsWith('<body><p>hi</p></body></html>')).toBe(true);
  });

  it('turns off WebRTC and DNS prefetching before the runtime and the frame run', () => {
    const doc = iframeDocument('<p>hi</p>', 'RUNTIME', '');
    expect(doc).toContain('x-dns-prefetch-control');
    expect(doc).toContain("webrtc 'block'");
    const lockdown = doc.indexOf("'RTCPeerConnection'");
    expect(lockdown).toBeGreaterThan(-1);
    expect(lockdown).toBeLessThan(doc.indexOf('RUNTIME'));
  });
});
