// What the jarvis MCP server tells the model about its tools, by group: what each group is for and when to use it.
// The harness passes it on (Claude Code shows a server's instructions to Claude; Pi adds them to its prompt), so
// Jarvis's base instructions (instructions.ts) say nothing about these tools. In English, like everything the
// model reads.
import { SHOW_UI_TOOL, SHOW_VISUAL_TOOL } from '../src/ui/blocks.ts';
import type { ControlSetup } from './control/tools.ts';
import { debugInstructions } from './debug.ts';

const SHOWING = `## Showing things: ${SHOW_UI_TOOL}, ${SHOW_VISUAL_TOOL} and the visual_ tools
- Show rather than tell. When a piece of UI would get the answer across faster (picking from options, showing an amount or a change, listing items, a schedule, steps), add it with ${SHOW_UI_TOOL}, and don't repeat its contents in your text: your text says the point in a sentence, the piece holds the details.
- When a picture would explain it better than words (how parts fit together, a flow, a map, a comparison), draw it with ${SHOW_VISUAL_TOOL} even if the user didn't ask for one.
- When the user talks about a visual, read it with visual_read first.`;

const QUIET = `## Answering without words: conversation_react
- When the user's words need no answer, react with conversation_react instead of words.`;

const MAC = `## The user's Mac: the desktop_ tools
- For "show me localhost:3000", open it in a browser with desktop_open, and arrange the windows with desktop_window if needed.`;

const OWN_BROWSER =
  "browser_open opens it in a tab of Jarvis's own in the user's Chrome, where sites the user is signed in to work as they are";
const SEPARATE_BROWSER =
  "browser_open opens it in Jarvis's own browser; for a site that needs a sign-in, the user signs in once in that window and it is remembered from then on";

const PAGES = (own: boolean) => `## Web pages: the browser_ tools
- To work inside a page, ${own ? OWN_BROWSER : SEPARATE_BROWSER}. If browser_tools lists the page's WebMCP tools, use them with browser_call_tool first; otherwise use browser_read and browser_act.
- When you build a web app for the user, build it with UI SDK (@ui-sdk/react) components (read the ui-sdk skill first) and expose WebMCP tools with createAgent and registerTools from @ui-sdk/react/agent (set registerTools' allow so that steps marked confirm are not let through), so that you can operate it with browser_tools and browser_call_tool.`;

const STEPS = `## Steps on the Mac
- The tools ask the user to confirm steps as the user's settings say, so don't ask the same thing again in your text.`;

const VOCABULARY = `## Speech vocabulary: the vocabulary_ tools
- When you notice the user's speech was misheard (the user said it again, or a name or word was clearly mistaken given the context), ask the user in one short sentence whether to add that word to the speech vocabulary, giving its right spelling and its reading or the misheard spelling.
- If they say yes, add it with vocabulary_set. Never add one without asking, and don't ask about the same word twice in one conversation.`;

const EXTENSIONS = `## What the user adds to Jarvis: settings_open, extensions_list and the mcp_server_, mcp_tool_, variable_, plugin_ and skill_ tools
- When the user asks to see their MCP servers or the settings, open the settings window with settings_open; extensions_list shows the same as text. Their MCP means these, not Claude Code's /mcp or claude.ai's connectors.
- Only when the user asks, add, change or remove them, or let an added server's tools run without asking (mcp_tool_allow, and mcp_tool_ask to undo it). Each change is confirmed on the screen, so don't ask again in your text.`;

/**
 * The jarvis server's instructions; the Mac's groups only when the wrapper runs those tools, and debug mode's only
 * while it is on.
 */
export function serverInstructions(
  control?: Pick<ControlSetup, 'browserMode'>,
  debug?: { repo: string | null },
): string {
  const groups = [
    SHOWING,
    QUIET,
    ...(control ? [MAC, PAGES(control.browserMode === 'own'), STEPS] : []),
    VOCABULARY,
    EXTENSIONS,
    ...(debug ? [debugInstructions(debug.repo)] : []),
  ];
  return `Jarvis's own tools: what the user sees on the screen, the user's Mac, and Jarvis's settings.\n\n${groups.join('\n\n')}`;
}
