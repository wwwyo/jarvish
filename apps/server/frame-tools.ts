import { FRAME_ADD_TOOL, frameAddInputSchema } from '@meow/shared/ui/frame.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { Conversations } from './conversations.ts';
import { scriptSyntaxError, TITLE_IN_FRAME, titleInFrame } from './frame-check.ts';
import type { Frames } from './frames.ts';

export interface FrameToolDeps {
  conversations: Conversations;
  frames: Frames;
  conversationId: string;
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function registerFrameTools(server: McpServer, deps: FrameToolDeps): void {
  const { conversations, frames, conversationId } = deps;

  server.registerTool(
    FRAME_ADD_TOOL,
    { title: 'Show it visually', description: FRAME_ADD_DESCRIPTION, inputSchema: frameAddInputSchema.shape },
    async ({ title, html, hosts }) => {
      if (titleInFrame(html)) return failure(TITLE_IN_FRAME);
      const unparsed = scriptSyntaxError(html);
      if (unparsed !== null) return failure(unparsed);
      if (!(await conversations.saidInTurn(conversationId))) return sayFirst();
      const frame = frames.add(conversationId, { title, html, hosts });
      await conversations.emitFromTool(conversationId, (turnId) => ({
        type: 'frame',
        turnId,
        frameId: frame.id,
        title,
      }));
      return text('Shown under your reply.');
    },
  );
}

function text(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }] };
}

function failure(message: string): ToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

export const SAY_FIRST = 'Nothing was shown: write your sentence about it first, then call this again.';

export function sayFirst(): ToolResult {
  return failure(SAY_FIRST);
}

const FRAME_ADD_DESCRIPTION = 'Shows an HTML frame under your reply. How to write one: the jarvis-screen skill.';
