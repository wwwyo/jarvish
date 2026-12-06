---
name: jarvis-screen
description: How to show things in Jarvis's spaces with show_visual and the visual_ and space tools. Read it before your first visual in a conversation, and when the user asks about, changes or moves what is on screen.
---

# Showing things on screen

## What goes on screen

- `show_visual` draws HTML in a space: options, amounts, lists, steps, a diagram, a flow, a map, a comparison, a table, anything with layout or motion.
- The screen draws it, so your text says the point in a sentence and does not repeat what it holds. When the user is talking by voice only, say what matters in words too.

## Writing a visual

- `html` is the inside of `<body>` (or a whole document). Scripts, SVG, canvas and CSS animation work.
- It runs in an isolated frame: no network, no outside files, no image URLs. Write images as SVG or `data:` URLs.
- Loaded beforehand, all optional: `React`, `ReactDOM`, `html` (htm bound to React, in place of JSX), `UI` (UI SDK's components) and `render(element)`, which draws into `#root`. The ui-sdk skill lists the components, their parts and props, with an example.
- Built from `UI` components with labels, a visual can be read and worked later (visual_read, visual_act), and the values the user changes reach you. Plain `<button>` or `<input>` cannot be read or worked.
- `jarvis.say(text)` sends `text` as the user's reply, and only from the user's press (a `UI.Button`'s `onClick`). Use it to offer options.
- `jarvis.useWorks(id)` in a component (or `jarvis.works()` and `jarvis.onWorks(listener)`) gives the work started with work_start, newest first and kept current: `id`, `title`, `kind`, `state` (`running`, `done`, `failed`, `stopped`), `steps`, `total`, `lastStep`. Leave `id` out for all of them. Use it when the user wants to see how work is going.
- There is no text input in a visual: ask in words or offer options with `jarvis.say`.

## Changing a visual

- `visual_act` changes values in place (`{"ref":"c2","action":"setValue","args":[30]}`, `{"ref":"Save","action":"press"}`); refs and actions come from `visual_read` or `visual_query`.
- `update_visual` redraws it with new html in the same place, and drops what the user changed in it. Use it when the drawing itself changes.
- When the user points at something on screen ("this", "with this value"), read it first: `visual_read` for one visual, `read_space` for a whole space.

## Spaces

- One space per subject. `space` is a short lowercase name such as `tokyo-weather`; things shown under the same name share one space, and a new name opens a new space beside the others. Left out, a piece joins the space this reply already showed something in.
- "This space" is the one last added to, redrawn or moved into: `list_spaces` lists it last, and `read_space` and `move_to_space` take it when no space is named.
- `move_to_space` moves one piece (its place in `list_spaces`, from 0) or, with no piece, everything, which merges two spaces. A new name pulls a piece out into a space of its own; a space left empty closes.
- `close_space` closes a space with everything in it; `close_visual` removes one visual.
