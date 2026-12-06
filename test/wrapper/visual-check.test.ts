import { describe, expect, it } from 'vitest';

import { bareControl, scriptSyntaxError, titleInVisual } from '../../wrapper/visual-check.ts';

describe('controls in a visual', () => {
  it('takes controls inside UI SDK elements, and plain text, tables and pictures', () => {
    expect(bareControl('<ui-button><button>Save</button></ui-button>')).toBeNull();
    expect(bareControl('<ui-tabs-tab value="a"\n  ><button type="button">A</button></ui-tabs-tab\n>')).toBeNull();
    expect(bareControl('<table><tr><td>1</td></tr></table><svg><circle r="2"/></svg><p>a < b</p>')).toBeNull();
    expect(bareControl('<!-- <button>old</button> --><p>x</p>')).toBeNull();
    expect(bareControl('<script>for (let i = 0; i<n; i++) {}</script>')).toBeNull();
  });

  it('names the first bare control, also one a script makes', () => {
    expect(bareControl('<label>Go <button>Go</button></label>')).toBe('button');
    expect(bareControl('<ui-button><button>a</button></ui-button><input type="range">')).toBe('input');
    expect(bareControl('<SELECT><option>a</option></SELECT>')).toBe('select');
    expect(bareControl('<script>document.body.append(document.createElement("textarea"))</script>')).toBe('textarea');
    expect(bareControl('<script>root.innerHTML = `<div><button>x</button></div>`</script>')).toBe('button');
  });
});

describe('a title in a visual', () => {
  it('finds an h1, also one a script makes, and nothing else', () => {
    expect(titleInVisual('<H1 class="t">Cloudflare</H1><p>x</p>')).toBe(true);
    expect(titleInVisual('<script>root.innerHTML = `<h1>x</h1>`</script>')).toBe(true);
    expect(titleInVisual('<script>document.createElement("h1")</script>')).toBe(true);
    expect(titleInVisual('<!-- <h1>old</h1> --><h2>Usage</h2><p>h1</p><h10>x</h10>')).toBe(false);
  });
});

describe('scripts in a visual', () => {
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
