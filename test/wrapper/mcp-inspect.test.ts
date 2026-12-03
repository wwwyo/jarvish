import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { inspectServer } from '../../wrapper/mcp-inspect.ts';

const ENTRY = { name: 'notes', type: 'stdio' as const, command: 'notes' };

/** A server reached in memory, made by `build`. */
function inMemory(build: (server: McpServer) => void) {
  return () => {
    const server = new McpServer({ name: 'notes', version: '0.0.0' });
    build(server);
    const [client, served] = InMemoryTransport.createLinkedPair();
    void server.connect(served);
    return client;
  };
}

describe('what an added MCP server offers', () => {
  it('lists its tools and resources, each description cut to its first line', async () => {
    const transport = inMemory((server) => {
      server.registerTool(
        'search',
        { title: 'Search notes', description: 'Searches the notes.\nMore about it.', inputSchema: { q: z.string() } },
        async () => ({ content: [] }),
      );
      server.registerTool('add', { description: 'Adds a note' }, async () => ({ content: [] }));
      server.registerResource('USER.md', 'notes:///USER.md', { description: 'Who the user is' }, (uri) => ({
        contents: [{ uri: uri.href, text: '' }],
      }));
    });
    expect(await inspectServer(ENTRY, { transport })).toEqual({
      tools: [
        { name: 'search', title: 'Search notes', description: 'Searches the notes.' },
        { name: 'add', description: 'Adds a note' },
      ],
      resources: [{ uri: 'notes:///USER.md', name: 'USER.md', description: 'Who the user is' }],
    });
  });

  it('lists no resources for a server that has none', async () => {
    const transport = inMemory((server) => {
      server.registerTool('add', { description: 'Adds a note' }, async () => ({ content: [] }));
    });
    expect(await inspectServer(ENTRY, { transport })).toEqual({
      tools: [{ name: 'add', description: 'Adds a note' }],
      resources: [],
    });
  });

  it('gives up on a server that never answers', async () => {
    const transport = () => InMemoryTransport.createLinkedPair()[0];
    await expect(inspectServer(ENTRY, { transport, timeoutMs: 50 })).rejects.toThrow();
  });
});
