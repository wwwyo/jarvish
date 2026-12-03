// The name of the window a UI piece or a visual shows in: one window per subject. Things shown under the same name
// share a window, which comes to the front; a new name opens another window, beside the ones open. The app makes
// the window's label from it (`view-<name>` in src-tauri/src/main.rs, which checks the same rule). Apart from
// blocks.ts, so the app's pages read it without zod.
export const WINDOW_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
