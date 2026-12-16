import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { ElicitationAsker } from '../../wrapper/elicitation.ts';
import { expand, exposedName, type OwnerServer, OwnerServers } from '../../wrapper/owner-servers.ts';
import { ja } from '../../wrapper/words/index.ts';

const opened: OwnerServers[] = [];
afterEach(async () => {
  for (const owners of opened.splice(0)) await owners.close();
});

function added(name: string): OwnerServer {
  return { kind: 'added', name, label: name, entry: { name, type: 'http', url: `https://${name}.example/mcp` } };
}

function serving(tools: string[], instructions?: string) {
  return () => {
    const [client, side] = InMemoryTransport.createLinkedPair();
    const server = new McpServer({ name: 'served', version: '0' }, instructions ? { instructions } : {});
    for (const tool of tools) {
      server.registerTool(
        tool,
        { description: `The ${tool} tool.`, inputSchema: { query: z.string().optional() } },
        (args) => ({
          content: [{ type: 'text', text: `${tool} ${JSON.stringify(args)}` }],
        }),
      );
    }
    void server.connect(side);
    return client;
  };
}

const asker: ElicitationAsker = {
  action: async () => null,
  words: () => ja,
  notice: async () => {},
};

describe("the owner's MCP servers, connected by the jarvis MCP server", () => {
  it('offers every tool as <server>__<tool> and calls it on its own server', async () => {
    const owners = new OwnerServers({
      servers: () => [added('notion'), added('linear')],
      transport: (entry) => serving(entry.name === 'notion' ? ['search'] : ['issues'], `Use ${entry.name} well.`)(),
      callTimeoutMs: 1_000,
    });
    opened.push(owners);
    expect((await owners.tools()).map((tool) => [tool.name, tool.server, tool.tool])).toEqual([
      ['notion__search', 'notion', 'search'],
      ['linear__issues', 'linear', 'issues'],
    ]);
    expect(owners.find('linear__issues')).toMatchObject({ server: 'linear', tool: 'issues' });
    expect(owners.find('linear__nothing')).toBeNull();
    expect(await owners.instructions()).toEqual([
      { server: 'notion', text: 'Use notion well.' },
      { server: 'linear', text: 'Use linear well.' },
    ]);
    const result = await owners.call('notion__search', { query: 'plans' }, asker);
    expect(result.content).toEqual([{ type: 'text', text: 'search {"query":"plans"}' }]);
  });

  it('gives up on a server whose transport never starts, and still connects the others', async () => {
    let closed = false;
    const stalled = {
      start: () => new Promise<void>(() => {}),
      send: async () => {},
      close: async () => {
        closed = true;
      },
    };
    const owners = new OwnerServers({
      servers: () => [added('slow'), added('other')],
      transport: (entry) => (entry.name === 'slow' ? stalled : serving(['ping'])()),
      connectTimeoutMs: 50,
      callTimeoutMs: 1_000,
    });
    opened.push(owners);
    expect((await owners.tools()).map((tool) => tool.name)).toEqual(['other__ping']);
    expect(await owners.failed()).toEqual(['slow']);
    expect(closed).toBe(true);
  });

  it('keeps a long name within what a model takes, and fills ${NAME} from the environment', () => {
    expect(exposedName('notion', 'search')).toBe('notion__search');
    const long = exposedName('a-server-with-a-rather-long-name', 'and_a_long_tool_name_too');
    expect(long.length).toBeLessThanOrEqual(44);
    expect(long).not.toBe(exposedName('a-server-with-a-rather-long-name', 'and_a_long_tool_name_two'));
    expect(expand('${HOME}/x ${MISSING:-fallback} ${MISSING}', { HOME: '/Users/me' })).toBe('/Users/me/x fallback ');
  });
});
