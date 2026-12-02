import { describe, expect, it } from 'vitest';
import { drawsOnPanel, toolLabel } from '../../wrapper/tool-labels.ts';

describe('what a step is doing, in a few words', () => {
  it('names what the common tools work on', () => {
    expect(toolLabel('WebSearch', { query: '東京  天気\n明日' })).toBe('「東京 天気 明日」を検索');
    expect(toolLabel('WebSearch', {})).toBe('ウェブを検索');
    expect(toolLabel('WebFetch', { url: 'https://docs.example.com/a/b?c=d' })).toBe('docs.example.com を読む');
    expect(toolLabel('Read', { file_path: '/Users/me/Jarvis/README.md' })).toBe('README.md を読む');
    expect(toolLabel('Edit', { file_path: '/a/b.ts' })).toBe('b.ts を書き換える');
    expect(toolLabel('Grep', { pattern: 'TODO' })).toBe('「TODO」を探す');
    expect(toolLabel('Bash', { command: 'ls -la', description: '中身を見る' })).toBe('中身を見る');
    expect(toolLabel('Bash', { command: 'ls -la' })).toBe('「ls -la」を実行');
    expect(toolLabel('REPL', { code: '...' })).toBe('コードで作業');
  });

  it('names MCP tools by their server, and the wrapper’s own by what they do', () => {
    expect(toolLabel('mcp__notion__search', { query: 'x' })).toBe('notion の search');
    expect(toolLabel('mcp__jarvis__desktop_open', { app: 'Safari' })).toBe('Safari を開く');
    expect(toolLabel('mcp__jarvis__browser_open', { url: 'https://example.com' })).toBe('example.com を開く');
    expect(toolLabel('mcp__jarvis__desktop_act', {})).toBe('Mac を操作');
    expect(toolLabel('Unknown', null)).toBe('Unknown');
  });

  it('cuts long words short', () => {
    const label = toolLabel('WebSearch', { query: 'あ'.repeat(100) });
    expect(label.length).toBeLessThan(60);
    expect(label).toContain('…');
  });

  it('leaves the tools that draw on the panel out of the steps', () => {
    expect(drawsOnPanel('mcp__jarvis__show_ui')).toBe(true);
    expect(drawsOnPanel('mcp__jarvis__show_visual')).toBe(true);
    expect(drawsOnPanel('mcp__jarvis__browser_open')).toBe(false);
    expect(drawsOnPanel('show_ui')).toBe(false);
  });
});
