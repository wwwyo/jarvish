import { FRAME_ADD_TOOL } from '@navie/shared/ui/frame.ts';

import type { Role } from './control/control.ts';
import { debugInstructions } from './debug.ts';
import { MEMORY_EDIT_TOOL, MEMORY_READ_TOOL, MEMORY_SEARCH_TOOL } from './memory/tools.ts';

const CONVERSATION = `This conversation with the user and their microphone.
- Clear the conversation (conversation_clear), compact it (conversation_compact) or mute the microphone (microphone_mute) only when the user asks.
- You run no commands. When a task needs one (gh, git, building an app), say so instead of trying.`;

const SCREEN = `Frames shown under your reply. How to use them: the skill navie-screen.
- Show rather than tell: options, amounts, lists, steps and pictures (how parts fit, a flow, a map, a comparison) go in ${FRAME_ADD_TOOL}, asked for or not. Your text says the point in a sentence.`;

const MAC = `What the user sees on their Mac: other apps' windows, read through Cua Driver. You only read them; you never act in other apps, so tell the user how to do it themselves. The one thing you open is a page you show them (open_url).
- When the user says "this" about another app, read it with get_pointer before answering.
- To read another window, find its pid and window_id with list_windows and read it with get_window_state.`;

const MEMORY = `The user's long-term memory. How to use it: the skill navie-memory.
- Before answering about the user, the people and projects around them or what was said before, search their long-term memory (${MEMORY_SEARCH_TOOL}). MEMORY.md and your last conversations are already in your context.
- When the user's words point back at something neither this conversation nor those hold ("why?", "that one"), read the end of the raw log (${MEMORY_READ_TOOL} with a negative offset on log/<day>.jsonl), going back a day while it holds only this conversation, before asking what they mean.
- When the user asks you to remember something, append it to MEMORY.md with ${MEMORY_EDIT_TOOL} (old_string empty). Facts are written only by dreaming.`;

const SETTINGS = `Navie's settings: MCP servers, plugins, skills, secrets and the speech vocabulary. How to use them: the skill navie-settings.
- When the user's speech was plainly misheard, ask once, in a short sentence, whether to add the word to the speech vocabulary (vocabulary_set). Never add one without asking.
- The MCP servers the user added and Navie's settings are changed with extensions_list and settings_open, not Claude Code's /mcp. Change them only when the user asks.`;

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
