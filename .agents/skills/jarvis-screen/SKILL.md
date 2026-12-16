---
name: jarvis-screen
description: How to show things in Jarvis's spaces with frame_add and the frame_ and space tools. Read it before your first frame in a conversation, and when the user asks about, changes or moves what is on screen.
---

# Showing things on screen

## What goes on screen

- `frame_add` draws HTML in a space: options, amounts, lists, steps, a diagram, a flow, a map, a comparison, a table, anything with layout or motion.
- The screen draws it, so your text says the point in a sentence and does not repeat what it holds.

## Writing a frame

- `html` is the inside of `<body>` (or a whole document): plain HTML, CSS and scripts. SVG, canvas and CSS animation work. There is no React, JSX or build step.
- No outside files or image URLs: write images as SVG or `data:` URLs.
- The space shows it flat, edge to edge, with nothing around it. Start with the content: `title` names the frame, and frame_add refuses an `<h1>`. Group with space and small headings, divide with a thin line at most: no boxed or rounded cards, panels, shadows or accent bars. Let it run as tall as it needs, since the space is a canvas the user pans: no scroll area or fixed height of its own. Frames sit side by side, the new one to the right of the last, and the user may move one or change its width, so lay it out for any width.
- Every control is a UI SDK element (`<ui-button><button>Save</button></ui-button>`, `ui-switch`, `ui-slider`, `ui-select`, `ui-tabs`, ...), already loaded with its default look. Name each one (a label part or `aria-label`): you read and work it later by that name (frame_read, frame_act), and the values the user changes reach you. frame_add refuses a bare `<button>`, `<input>`, `<select>` or `<textarea>`. Text, tables and pictures stay plain HTML. The ui-sdk skill lists the elements, how they nest and their events.
- `jarvis.say(text)` sends `text` as the user's reply, and only from the user's press (in a `ui-button`'s `action` listener). Use it to offer options.
- `jarvis.works()` and `jarvis.onWorks(listener)` give the work Jarvis does on its own (bringing in the user's files, dreaming), newest first and kept current: `id`, `title`, `kind`, `state` (`running`, `done`, `failed`, `stopped`), `steps`, `total`, `lastStep`. Use them when the user wants to see how work is going.
- `fetch("https://…")` reaches only the hosts listed in frame_add's `hosts`. Jarvis makes the request for the frame: the user allows each host on a card the first time, and every request that is not GET or HEAD. Reads the user always allowed hold for that frame and host only, after a restart too: change a frame with frame_change rather than showing a new one, which asks again. In a header, `${NAME}` is replaced by the value of the secret NAME kept in Jarvis (`extensions_list` names them, `secret_set` asks the user for a new one); write it in a plain string, not a template literal, and the value never reaches the frame. Show a failed request in the frame.
- There is no text input in a frame: ask in words or offer options with `jarvis.say`.

## Changing a frame

- `frame_act` changes values in place (`{"ref":"c2","action":"setValue","args":[30]}`, `{"ref":"Save","action":"press"}`); refs and actions come from `frame_read` or `frame_query`.
- `frame_change` redraws it with new html in the same place, and drops what the user changed in it. Use it when the drawing itself changes.
- When the user points at something on screen ("this", "with this value"), read it first: `frame_read` for one frame, `space_read` for a whole space.
- When they mean something in another app ("これ何？" over a page, a message, a button), `screen_look` gives the window they pointed at as Cua Driver read it when they finished speaking: the text selected in it (`selected`), the text under the pointer, then the rest of the window nearest it. When the text does not explain it, ask for `image`. It reads nothing when they pointed at a space: read the space then.

## Spaces

- One space per subject. `space` is a short lowercase name such as `tokyo-weather`; things shown under the same name share one space, and a new name opens a new space beside the others. Spaces are kept until the user deletes one, across conversations: before a new name, check `space_list` for a space on the same subject.
- A space keeps to its subject. A frame on another subject or for another purpose goes in a new space under its own name, even in the same reply and even when it came up there.
- "This space" is the one the user is looking at, when their message says so (`[Jarvis] The user is looking at the space …`); otherwise the one changed last, which `space_list` lists first. `space_read` takes it when no space is named.
- `frame_remove` removes one frame. Only the user deletes a space.
- The screen shows what these steps did, so do them without words: no "Removed it". Say something only when one fails.
