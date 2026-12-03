// Claude Code's permission modes the owner can pick in the settings window, shared by wrapper/ and app/. The first
// is the default: auto lets Claude Code's classifier run what it judges safe and stop the rest; default asks before
// each step no rule allows; acceptEdits asks for all but file edits.
export const PERMISSION_MODES = ['auto', 'default', 'acceptEdits'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return PERMISSION_MODES.some((mode) => mode === value);
}
