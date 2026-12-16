import {
  type Command,
  type CommandAction,
  type CustomKind,
  DEFAULT_SEND_KEY,
  SEND_ID,
  type SendKey,
} from '@meow/shared/commands.ts';

export interface CommandDraft {
  name: string;
  description: string;
  kind: CustomKind;
  value: string;
  key: SendKey;
}

export const BLANK_DRAFT: CommandDraft = { name: '', description: '', kind: 'url', value: '', key: DEFAULT_SEND_KEY };

export function isBuiltIn(command: Pick<Command, 'id'>): boolean {
  return command.id === SEND_ID;
}

export function draftOf(command: Command): CommandDraft {
  const { name, description, action } = command;
  switch (action.kind) {
    case 'send':
      return { ...BLANK_DRAFT, name, description, key: action.key };
    case 'url':
      return { ...BLANK_DRAFT, name, description, kind: 'url', value: action.url };
    case 'app':
      return { ...BLANK_DRAFT, name, description, kind: 'app', value: action.app };
    case 'snippet':
      return { ...BLANK_DRAFT, name, description, kind: 'snippet', value: action.text };
  }
}

function actionOf(draft: CommandDraft, builtIn: boolean): CommandAction {
  if (builtIn) return { kind: 'send', key: draft.key };
  switch (draft.kind) {
    case 'url':
      return { kind: 'url', url: draft.value.trim() };
    case 'app':
      return { kind: 'app', app: draft.value.trim() };
    case 'snippet':
      return { kind: 'snippet', text: draft.value };
  }
}

export function draftReady(draft: CommandDraft, builtIn: boolean): boolean {
  return draft.name.trim() !== '' && (builtIn || draft.value.trim() !== '');
}

export function commandOf(draft: CommandDraft, was: Pick<Command, 'id' | 'on'>): Command {
  return {
    id: was.id,
    name: draft.name.trim(),
    description: draft.description.trim(),
    on: was.on,
    action: actionOf(draft, isBuiltIn(was)),
  };
}

export function withCommand(list: readonly Command[], command: Command): Command[] {
  return list.some((each) => each.id === command.id)
    ? list.map((each) => (each.id === command.id ? command : each))
    : [...list, command];
}

export function withoutCommand(list: readonly Command[], id: string): Command[] {
  return isBuiltIn({ id }) ? [...list] : list.filter((each) => each.id !== id);
}

export function switched(list: readonly Command[], id: string, on: boolean): Command[] {
  return list.map((each) => (each.id === id ? { ...each, on } : each));
}
