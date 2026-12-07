import { describe, expect, it } from 'vitest';

import { filePaths, pathsByName } from '../../src/paths.ts';

describe('a path read aloud', () => {
  it('is said by the name of what it points to, without folders or extension', () => {
    expect(pathsByName('chezmoi apply は .codex/config.toml のところで止まりました。')).toBe(
      'chezmoi apply は config のところで止まりました。',
    );
    expect(pathsByName('Open ~/src/github.com/wwwyo/me now.')).toBe('Open me now.');
    expect(pathsByName('I changed wrapper/instructions.ts.')).toBe('I changed instructions.');
    expect(pathsByName('/Users/yuito/.zshrc を直しました')).toBe('zshrc を直しました');
    expect(pathsByName('in app/ and ./build')).toBe('in app and build');
    expect(pathsByName('`src/paths.ts` を足した')).toBe('`paths` を足した');
    expect(pathsByName('test/app/paths.test.ts を足した')).toBe('paths を足した');
    expect(pathsByName('dist/app.tar.gz')).toBe('app');
  });

  it('leaves words with a slash that are not paths', () => {
    for (const text of [
      'TikTok/Shorts で出す',
      '12/27 締切',
      '2026/12/07 に',
      'and/or',
      'km/h',
      '1/2 だけ',
      '@ui-sdk/react を使う',
      'A / B',
    ]) {
      expect(pathsByName(text)).toBe(text);
    }
  });

  it('marks where the spoken name stands in the path', () => {
    const text = 'は .codex/config.toml で';
    const [path] = filePaths(text);
    expect(path && text.slice(path.from, path.to)).toBe('.codex/config.toml');
    expect(path && text.slice(path.name.from, path.name.to)).toBe('config');
  });
});
