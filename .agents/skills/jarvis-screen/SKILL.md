---
name: jarvis-screen
description: How to show things in Jarvis's spaces with show_visual and the visual_ and space tools. Read it before your first visual in a conversation, and when the user asks about, changes or moves what is on screen.
---

# Showing things on screen

## What goes on screen

- `show_visual` draws HTML in a space: options, amounts, lists, steps, a diagram, a flow, a map, a comparison, a table, anything with layout or motion.
- The screen draws it, so your text says the point in a sentence and does not repeat what it holds. When the user is talking by voice only, say what matters in words too.

## Writing a visual

- `html` is the inside of `<body>` (or a whole document): plain HTML, CSS and scripts. SVG, canvas and CSS animation work. There is no React, JSX or build step.
- No outside files or image URLs: write images as SVG or `data:` URLs.
- The space shows it flat, edge to edge, with nothing around it. Start with the content: `title` names the visual, and show_visual refuses an `<h1>`. Group with space and small headings, divide with a thin line at most: no boxed or rounded cards, panels, shadows or accent bars. Let it run as tall as it needs, since the space scrolls: no scroll area or fixed height of its own.
- Every control is a UI SDK element (`<ui-button><button>Save</button></ui-button>`, `ui-switch`, `ui-slider`, `ui-select`, `ui-tabs`, ...), already loaded with its default look. Name each one (a label part or `aria-label`): you read and work it later by that name (visual_read, visual_act), and the values the user changes reach you. show_visual refuses a bare `<button>`, `<input>`, `<select>` or `<textarea>`. Text, tables and pictures stay plain HTML. The ui-sdk skill lists the elements, how they nest and their events.
- `jarvis.say(text)` sends `text` as the user's reply, and only from the user's press (in a `ui-button`'s `action` listener). Use it to offer options.
- `jarvis.works()` and `jarvis.onWorks(listener)` give the work started with work_start, newest first and kept current: `id`, `title`, `kind`, `state` (`running`, `done`, `failed`, `stopped`), `steps`, `total`, `lastStep`. Use them when the user wants to see how work is going.
- `fetch("https://…")` reaches only the hosts listed in show_visual's `hosts`. Jarvis makes the request for the visual: the user allows each host on a card the first time, and every request that is not GET or HEAD. Reads the user always allowed hold for that visual and host only, after a restart too: change a visual with update_visual rather than showing a new one, which asks again. In a header, `${NAME}` is replaced by the value of the variable NAME kept in Jarvis (`extensions_list` names them, `variable_set` asks the user for a new one); write it in a plain string, not a template literal, and the value never reaches the visual. Show a failed request in the visual.
- There is no text input in a visual: ask in words or offer options with `jarvis.say`.

## Changing a visual

- `visual_act` changes values in place (`{"ref":"c2","action":"setValue","args":[30]}`, `{"ref":"Save","action":"press"}`); refs and actions come from `visual_read` or `visual_query`.
- `update_visual` redraws it with new html in the same place, and drops what the user changed in it. Use it when the drawing itself changes.
- When the user points at something on screen ("this", "with this value"), read it first: `visual_read` for one visual, `read_space` for a whole space.

## Spaces

- One space per subject. `space` is a short lowercase name such as `tokyo-weather`; things shown under the same name share one space, and a new name opens a new space beside the others. Left out, a piece joins the space this reply already showed something in.
- A space keeps to its subject. A visual on another subject or for another purpose goes in a new space under its own name, even in the same reply and even when it came up there.
- "This space" is the one the user is looking at, when their message says so (`[Jarvis] The user is looking at the space …`); otherwise the one last added to, redrawn or moved into, which `list_spaces` lists last. `read_space` and `move_to_space` take it when no space is named.
- `move_to_space` moves one piece (its place in `list_spaces`, from 0) or, with no piece, everything, which merges two spaces. A new name pulls a piece out into a space of its own; a space left empty closes.
- `close_space` closes a space with everything in it; `close_visual` removes one visual.
- The screen shows what these steps did, so do them without words: no "Closed" or "Moved it". Say something only when one fails.
