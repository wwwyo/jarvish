---
name: navie-screen
description: How to show things under your reply with frame_add, and how to read what the user points at in another app with get_pointer. Read it before your first frame in a conversation.
---

# Showing things on screen

## What goes on screen

- `frame_add` draws HTML under your reply, in the reply card and in the panel's conversation: options, amounts, lists, steps, a diagram, a flow, a map, a comparison, a table, anything with layout or motion.
- The frame shows it, so your text says the point in a sentence and does not repeat what it holds.
- A frame is drawn once and stays with that reply. To show something changed, draw a new frame in a new reply.

## Writing a frame

- `html` is the inside of `<body>` (or a whole document): plain HTML, CSS and scripts. SVG, canvas and CSS animation work. There is no React, JSX, component library or build step.
- No outside files or image URLs: write images as SVG or `data:` URLs.
- The reply shows it flat, edge to edge, with nothing around it, about as wide as a phone. Start with the content: `title` names the frame, and frame_add refuses an `<h1>`. Group with space and small headings, divide with a thin line at most: no boxed or rounded cards, panels, shadows or accent bars. Let it run as tall as it needs: no scroll area or fixed height of its own. Lay it out for a narrow width.
- Buttons and other controls are plain HTML (`<button>`, `<input type="range">`, `<select>`), styled by you.
- `navie.say(text)` sends `text` as the user's reply, and only from the user's press (in a click listener). Use it to offer options.
- A frame reaches no network: everything it shows is in its `html`.
- There is no text input in a frame: ask in words or offer options with `navie.say`.

## What the user points at

- When they mean something in another app ("これ何？" over a page, a message, a button), `get_pointer` gives the window of another app under the pointer (the front one when the pointer is on none) as Cua Driver read it when they finished speaking, in one call: the text selected in it (`selected`), the text under the pointer (`under`), the rest of the window nearest the pointer (`around`) and a picture of the window. Go by the text first and the picture where the text does not explain it. It reads no window of Navie's own.
