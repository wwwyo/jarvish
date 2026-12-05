// Claude Code's permission modes the owner can pick in the settings window, shared by wrapper/ and app/. The first
// is the default: auto lets Claude Code's classifier run what it judges safe and stop the rest; default asks before
// each step no rule allows; acceptEdits asks for all but file edits; bypassPermissions ("yolo") asks for nothing
// (the tools of the owner's MCP servers still ask when the owner set them to, and so do Jarvis's own cards).
export const PERMISSION_MODES = ['auto', 'default', 'acceptEdits', 'bypassPermissions'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return PERMISSION_MODES.some((mode) => mode === value);
}
