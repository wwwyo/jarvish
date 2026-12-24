# Navie's desktop app

Tauri 2 (Rust) and React 19 with UI SDK (`@ui-sdk/react`; the skill ui-sdk). Commands and the rules of the whole repository: [AGENTS.md](../../AGENTS.md).

- `bun run app:build` builds the frame runtime first, then the page, into `dist/app`.
- `src-tauri/` needs Rust. Run `cargo test`, `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check` there. On Linux it also needs WebKitGTK (the `desktop` job in `.github/workflows/ci.yml`).

## Rules

- **Keep frames isolated.** A frame Navie draws runs in the app's sandboxed `frame:` iframe with no network, connections, nested frames or forms. It never reaches the page, the token or the server. Its only line out is `postMessage`, whose messages the page checks for shape and passes on as data (`navie.say`, only from the owner's press). Frames use no UI SDK.
- **Only `app/storage.ts` touches `localStorage`**, under the keys of `packages/shared/src/storage-keys.ts`. `jarvish/local-storage` fails anywhere else.
- **Navie reaches every setting.** The values the app keeps (`packages/shared/src/app-settings.ts`) go through `APP_SETTINGS` in `app/settings.ts`. A new native command in `src-tauri/src/main.rs` or a new storage key needs a row in `apps/server/setting-reach.ts`.
- **Reading a selection sends no key and leaves the clipboard untouched.** `src-tauri/src/selection.rs` reads it through Accessibility, only when the focused element is in the window `get_pointer` picked. `pointing.rs` gives no pointer over Navie's own windows.
- **Colors, type and spacing come from [design.md](../../design.md)**, which the top of `app/styles.css` copies.
- The app's words live in `app/i18n/`, in English and Japanese.
