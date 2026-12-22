---
name: ui-sdk
description: How to build apps/desktop/app/ with UI SDK (@ui-sdk/react and @ui-sdk/core, version 0.1.0-beta.25). Use it when changing apps/desktop/app/ code that uses @ui-sdk/*. Covers where its reference lives, how components are imported and styled, and the rules it keeps.
---

# UI SDK

UI SDK (from vercel-labs/ui) is a library of UI behaviors: keyboard navigation, focus, selection, popups and the ARIA they need. `@ui-sdk/core` holds the behaviors and `@ui-sdk/react` renders them as React components. They render no styles of their own; `@ui-sdk/core/web.css` gives them a default look, which `apps/desktop/app/styles.css` themes.

This skill is written for version **0.1.0-beta.25**. The library is in beta and changes between versions: where the installed types or docs disagree with this page, they win.

`@ui-sdk/react` and `@ui-sdk/core` move together in Dependabot's `ui-sdk` group (`.github/dependabot.yml`). Add a commit to that PR that brings this skill to the new version.

Frames are plain HTML, CSS and JavaScript and use no UI SDK. Only `apps/desktop/app/` uses it.

## The reference

- `node_modules/@ui-sdk/react/docs/llms.txt` is the index. Read only the component pages you need (`docs/components/<name>.md`).
- `docs/core.md` and `docs/agents.md` are long: search them by heading, never read them whole.
- The `.d.ts` files in `node_modules/@ui-sdk/react/` and `node_modules/@ui-sdk/core/` are the API. Don't read compiled `dist/*.js`.

## Rules

- **Import each component from its own entry**: `import { Select, SelectTrigger } from "@ui-sdk/react/select"`. Never from the package root, never `@ui-sdk/core/internal/*`.
- **One shape.** A root holds the state, and its parts nest inside it as the component's page shows. Your own layout elements can sit between them.
- **Start or change.** `default*` props set where it starts; `value`, `checked`, `open` or `pressed` with their `on*Change` make it controlled. Keep app state in the change callbacks (`onValueChange`, `onCheckedChange`, `onOpenChange`), not in click or key listeners.
- **Name every control** with its label part or `aria-label` when there is no visible text.
- **Style from state**: target `data-slot` (a root's is the component's name, like `switch`; a part's is `<component>-<part>`, like `select-trigger`) and state attributes like `data-open`, `data-checked`, `data-selected`, `data-highlighted`, `data-pressed`, `data-disabled`. Never inline styles for state, and never generated ids.
- **Colors come from design.md**: every color in `apps/desktop/app/styles.css` is one of its tokens. Don't fight web.css with `!important`.
- **Don't hand-roll what UI SDK has.** A `div` with `role="listbox"`, `"tablist"`, `"switch"`, `"slider"`, `"radiogroup"`, `"dialog"` or `"menu"` is almost always a mistake.
