// The entry of the one executable the desktop app ships (bun run sidecars). With no argument it is Jarvis
// (main.ts); `hook` (and `hook status`) is the hook and status line Claude Code runs (claude-code/hook.mjs), so
// nothing outside the executable is needed.
if (process.argv[2] === 'hook') await import('./claude-code/hook.mjs');
else await import('./main.ts');

export {};
