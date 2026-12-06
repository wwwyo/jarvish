import { describe, expect, it } from 'vitest';

import { bareControl } from '../../wrapper/visual-check.ts';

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
