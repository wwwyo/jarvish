import { describe, expect, it } from 'vitest';

import { drawsOnPanel, toolLabel } from '../../wrapper/tool-labels.ts';
import { en, ja } from '../../wrapper/words/index.ts';

describe('what a step is doing, in a few words', () => {
  it('names what the common tools work on', () => {
    expect(toolLabel('WebSearch', { query: '東京  天気\n明日' }, ja)).toBe('「東京 天気 明日」を検索');
    expect(toolLabel('WebSearch', {}, ja)).toBe('ウェブを検索');
    expect(toolLabel('WebFetch', { url: 'https://docs.example.com/a/b?c=d' }, ja)).toBe('docs.example.com を読む');
    expect(toolLabel('Read', { file_path: '/Users/me/Jarvis/README.md' }, ja)).toBe('README.md を読む');
    expect(toolLabel('Edit', { file_path: '/a/b.ts' }, ja)).toBe('b.ts を書き換える');
    expect(toolLabel('Grep', { pattern: 'TODO' }, ja)).toBe('「TODO」を探す');
    expect(toolLabel('Bash', { command: 'ls -la', description: '中身を見る' }, ja)).toBe('中身を見る');
    expect(toolLabel('Bash', { command: 'ls -la' }, ja)).toBe('「ls -la」を実行');
    expect(toolLabel('REPL', { code: '...' }, ja)).toBe('コードで作業');
  });

  it('names MCP tools by their server, and the wrapper’s own by what they do', () => {
    expect(toolLabel('mcp__notion__search', { query: 'x' }, ja)).toBe('notion の search');
    expect(toolLabel('mcp__jarvis__notion__search', { query: 'x' }, ja)).toBe('notion の search');
    expect(toolLabel('mcp__claude_ai_Gmail__search_threads', {}, en)).toBe('search_threads of Gmail');
    expect(toolLabel('mcp__jarvis__mac_launch_app', { name: 'Safari' }, ja)).toBe('Safari を開く');
    expect(toolLabel('mcp__jarvis__open_url', { url: 'https://example.com/a' }, ja)).toBe('example.com を開く');
    expect(toolLabel('mcp__jarvis__mac_browser_navigate', { url: 'https://example.com' }, ja)).toBe(
      'example.com を開く',
    );
    expect(toolLabel('mcp__jarvis__mac_click', {}, ja)).toBe('Mac を操作');
    expect(toolLabel('Unknown', null, ja)).toBe('Unknown');
  });

  it('speaks the language the owner picked', () => {
    expect(toolLabel('WebSearch', { query: 'tokyo weather' }, en)).toBe('Search "tokyo weather"');
    expect(toolLabel('Read', { file_path: '/Users/me/Jarvis/README.md' }, en)).toBe('Read README.md');
    expect(toolLabel('mcp__notion__search', {}, en)).toBe('search of notion');
    expect(toolLabel('mcp__jarvis__mac_launch_app', {}, en)).toBe('Open an app');
    expect(toolLabel('mcp__jarvis__microphone_mute', {}, ja)).toBe('マイクをミュートする');
    expect(toolLabel('TodoWrite', {}, en)).toBe('Sort out what to do');
  });

  it('cuts long words short', () => {
    const label = toolLabel('WebSearch', { query: 'あ'.repeat(100) }, ja);
    expect(label.length).toBeLessThan(60);
    expect(label).toContain('…');
  });

  it('leaves the tools that draw on the panel out of the steps', () => {
    expect(drawsOnPanel('mcp__jarvis__frame_add')).toBe(true);
    expect(drawsOnPanel('mcp__jarvis__conversation_react')).toBe(true);
    expect(drawsOnPanel('mcp__jarvis__mac_browser_navigate')).toBe(false);
    expect(drawsOnPanel('frame_add')).toBe(false);
  });
});
