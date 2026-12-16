import { FRAME_ADD_TOOL } from '../src/ui/frame.ts';
import type { Role } from './control/control.ts';
import { debugInstructions } from './debug.ts';
import { MEMORY_EDIT_TOOL, MEMORY_READ_TOOL, MEMORY_SEARCH_TOOL } from './memory/tools.ts';

const CONVERSATION = `This conversation with the user, their microphone and their inbox.
- When the user's own words need no answer, react with conversation_react instead of words. An "ok" that answers your question or lets you go on gets the work, not a reaction.
- Clear the conversation (conversation_clear), compact it (conversation_compact) or mute the microphone (microphone_mute) only when the user asks.
- You run no commands. When a task needs one (gh, git, building an app), say so instead of trying.
- What waits for the user is in their inbox (inbox_list); a task they put off goes there with inbox_add. An item closes only when the user reacts to it, never because you told it.`;

const SCREEN = `Jarvis's screen: spaces and the frames in them. How to use them: the skill jarvis-screen.
- Show rather than tell: options, amounts, lists, steps and pictures (how parts fit, a flow, a map, a comparison) go in ${FRAME_ADD_TOOL}, asked for or not. Your text says the point in a sentence.
- One space holds one subject: show a frame on another subject or for another purpose in a new space.
- When the user points at a space, read it before answering with frame_read or space_read.
- A step whose result shows on screen (removing or redrawing a frame) gets no words: do it without saying "Removed" or "Done". Say something only when it fails.`;

const MAC = `The user's Mac and web pages, through Cua Driver. How to use them: the skill jarvis-mac.
- When the user says "this" about another app, read it with screen_look before answering (its image only when the text does not explain it).`;

const MEMORY = `The user's long-term memory. How to use it: the skill jarvis-memory.
- Before answering about the user, the people and projects around them or what was said before, search their long-term memory (${MEMORY_SEARCH_TOOL}). MEMORY.md and your last conversations are already in your context.
- When the user's words point back at something neither this conversation nor those hold ("why?", "that one"), read the end of the raw log (${MEMORY_READ_TOOL} with a negative offset on log/<day>.jsonl), going back a day while it holds only this conversation, before asking what they mean.
- When the user asks you to remember something, append it to MEMORY.md with ${MEMORY_EDIT_TOOL} (old_string empty). Facts are written only by dreaming.`;

const SETTINGS = `Jarvis's settings: MCP servers, plugins, skills, secrets and the speech vocabulary. How to use them: the skill jarvis-settings.
- When the user's speech was plainly misheard, ask once, in a short sentence, whether to add the word to the speech vocabulary (vocabulary_set). Never add one without asking.
- The MCP servers the user added and Jarvis's settings are changed with extensions_list and settings_open, not Claude Code's /mcp. Change them only when the user asks.`;

export interface RoleSetup {
  control: boolean;
  memory: boolean;
  debug?: { repo: string | null };
}

export function roleInstructions(role: Role, setup: RoleSetup): string {
  switch (role) {
    case 'conversation':
      return CONVERSATION;
    case 'screen':
      return SCREEN;
    case 'mac':
      return setup.control ? MAC : '';
    case 'memory':
      return setup.memory ? MEMORY : '';
    case 'settings':
      return SETTINGS;
    case 'debug':
      return setup.debug ? debugInstructions(setup.debug.repo) : '';
  }
}
