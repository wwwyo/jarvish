---
name: jarvis-screen
description: How to show things in Jarvis's windows with show_ui, show_visual and the visual_ and window tools. Read it before your first visual in a conversation, and when the user asks about, changes or moves what is on screen.
---

# Showing things on screen

## UI pieces or a visual

- `show_ui` adds small fixed pieces: `choices` (buttons that send their text as the user's reply), `meter` (an amount within a range) and `list` (items). Use it to offer options and get an answer.
- `show_visual` draws free-form HTML: a diagram, a flow, a map, a comparison, a table, anything with layout or motion.
- The screen draws them, so your text says the point in a sentence and does not repeat what they hold. When the user is talking by voice only, say what matters in words too.

## Writing a visual

- `html` is the inside of `<body>` (or a whole document). Scripts, SVG, canvas and CSS animation work.
- It runs in an isolated frame: no network, no outside files, no image URLs. Write images as SVG or `data:` URLs.
- Loaded beforehand, all optional: `React`, `ReactDOM`, `html` (htm bound to React, in place of JSX), `UI` (UI SDK's components) and `render(element)`, which draws into `#root`. The ui-sdk skill lists the components, their parts and props, with an example.
- Built from `UI` components with labels, a visual can be read and worked later (visual_read, visual_act), and the values the user changes reach you. Plain `<button>` or `<input>` cannot be read or worked.
- There is no text input in a visual: ask in words or with show_ui's choices.

## Changing a visual

- `visual_act` changes values in place (`{"ref":"c2","action":"setValue","args":[30]}`, `{"ref":"Save","action":"press"}`); refs and actions come from `visual_read` or `visual_query`.
- `update_visual` redraws it with new html in the same place, and drops what the user changed in it. Use it when the drawing itself changes.
- When the user points at something on screen ("this", "with this value"), read it first: `visual_read` for one visual, `read_window` for a whole window.

## Windows

- One window per subject. `window` is a short lowercase name such as `tokyo-weather`; things shown under the same name share one window, and a new name opens a new window beside the others. Left out, a piece joins the window this reply already showed something in.
- "This window" is the one last added to, redrawn or moved into: `list_windows` lists it last, and `read_window` and `move_to_window` take it when no window is named.
- `move_to_window` moves one piece (its place in `list_windows`, from 0) or, with no piece, everything, which merges two windows. A new name pulls a piece out into a window of its own; a window left empty closes.
- `close_window` closes a window with everything in it; `close_visual` removes one visual.
