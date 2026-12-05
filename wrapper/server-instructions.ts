// What the jarvis MCP server tells the model every turn: what the server is, and the few rules that must fire without
// being looked up (when to show, react, read the screen, ask about a word). How to use each group of tools is in the
// shipped skills (jarvis-screen, jarvis-mac, jarvis-settings), read when needed; what code can check is checked by
// the tools themselves. The harness passes these on (Claude Code shows a server's instructions to Claude; Pi adds
// them to its prompt). In English, like everything the model reads.
import { SHOW_UI_TOOL, SHOW_VISUAL_TOOL } from '../src/ui/blocks.ts';
import type { ControlSetup } from './control/tools.ts';
import { debugInstructions } from './debug.ts';

const RULES = `- Show rather than tell: options, amounts, lists and steps go in ${SHOW_UI_TOOL}; a picture (how parts fit, a flow, a map, a comparison) goes in ${SHOW_VISUAL_TOOL}, asked for or not. Your text says the point in a sentence.
- When the user points at what is on screen, read it (visual_read, read_window) before answering.
- When the user's words need no answer, react with conversation_react instead of words. An "ok" that answers your question or lets you go on gets the work, not a reaction.
- Clear the conversation (conversation_clear) or mute the microphone (microphone_mute) only when the user asks.
- When the user's speech was plainly misheard, ask once, in a short sentence, whether to add the word to the speech vocabulary (vocabulary_set). Never add one without asking.
- The user's MCP servers and settings are Jarvis's (extensions_list, settings_open), not Claude Code's /mcp or claude.ai's connectors. Change them only when the user asks.`;

/**
 * The jarvis server's instructions; the Mac's line only when the wrapper runs those tools, and debug mode's part only
 * while it is on.
 */
export function serverInstructions(
  control?: Pick<ControlSetup, 'browserMode'>,
  debug?: { repo: string | null },
): string {
  const skills = ['jarvis-screen', ...(control ? ['jarvis-mac'] : []), 'jarvis-settings'];
  const what = control
    ? "the screen, the user's Mac and web pages, and Jarvis's settings"
    : "the screen and Jarvis's settings";
  return [
    `Jarvis's own tools: ${what}. Steps that change something are confirmed on a card, so don't ask again in your text. How to use them: the skills ${skills.join(', ')}.`,
    RULES,
    ...(debug ? [debugInstructions(debug.repo)] : []),
  ].join('\n\n');
}
