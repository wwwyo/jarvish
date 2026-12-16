import { describe, expect, it } from 'vitest';

import { scriptSyntaxError, titleInFrame } from '../../wrapper/frame-check.ts';

describe('a title in a frame', () => {
  it('finds an h1, also one a script makes, and nothing else', () => {
    expect(titleInFrame('<H1 class="t">Cloudflare</H1><p>x</p>')).toBe(true);
    expect(titleInFrame('<script>root.innerHTML = `<h1>x</h1>`</script>')).toBe(true);
    expect(titleInFrame('<script>document.createElement("h1")</script>')).toBe(true);
    expect(titleInFrame('<!-- <h1>old</h1> --><h2>Usage</h2><p>h1</p><h10>x</h10>')).toBe(false);
  });
});

describe('scripts in a frame', () => {
  it('names the script and line that does not parse', () => {
    expect(scriptSyntaxError('<p>x</p><script>const a = 1;\nconst b = ;</script>')).toMatch(
      /<script> number 1 does not parse \(line 2\)/,
    );
    expect(scriptSyntaxError('<script>ok()</script><script type="text/javascript">if (</script>')).toMatch(/number 2/);
  });

  it('leaves scripts that parse, modules, data and outside sources alone', () => {
    expect(scriptSyntaxError('<script>render(data); const s = "</div>";</script>')).toBeNull();
    expect(scriptSyntaxError('<script type="module">import x from "y"; await x()</script>')).toBeNull();
    expect(scriptSyntaxError('<script type="application/json">{"a":</script>')).toBeNull();
    expect(scriptSyntaxError('<script src="x.js"></script>')).toBeNull();
    expect(scriptSyntaxError('<script>const a = 1;</script x><script>const b = 2;</script>')).toBeNull();
    expect(scriptSyntaxError('<!-- <script>const a = ;</script> --><p>x</p>')).toBeNull();
  });

  it('ends a script where HTML does', () => {
    expect(scriptSyntaxError('<script>const a = ;</script\t\n bar>')).toMatch(/number 1/);
    expect(scriptSyntaxError('<script>ok()</script/><script>if (</script>')).toMatch(/number 2/);
  });
});
