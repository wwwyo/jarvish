---
name: jarvis-mac
description: How to work on the user's Mac and in web pages with the desktop_, field_ and browser_ tools, and how to build a web app Jarvis can operate. Read it before operating an app or a page.
---

# The user's Mac and web pages

`what` on a step is the phrase the card shows, in the user's language ("press the send button on the mail").

## Apps and windows (desktop_)

- To open an app the user names in their own words ("カレンダー", "the chat app"), find it in `desktop_list` `installed` (`name`, and `shown`, the name the Mac shows) and pass its `name` to `desktop_open`.
- To show a page or a local server ("show me localhost:3000"), open it with `desktop_open` (url, and app for a browser other than the default), then arrange the windows with `desktop_window` if needed.
- `desktop_window` places a window in an area of a display (`place`, display 0 is the main one), or focuses, minimizes, maximizes, restores, moves or resizes it. Choose the window by app, by windowId from `desktop_list`, or by title.
- To work inside an app: `desktop_read` it, pass a returned @ref to `desktop_act`, then `desktop_read` again to check what happened. Refs go stale when the screen changes.
- `desktop_quit` quits normally; the app asks about saving itself.

## The text the user is writing (field_)

- When the user asks to change what they are writing in another app ("さっきの文を丁寧にして", "make it shorter", "戻して"), `field_read` the field, then `field_replace` it with the whole new text. Keep their line breaks; nothing is sent. To undo, write back the text read before.

## Web pages (browser_)

- `browser_open` opens a page in Jarvis's tab in the user's Chrome or in Jarvis's own browser (its description says which). The user's other tabs are never touched.
- Use the page's WebMCP tools first: `browser_tools` lists them (with a tool name, its input), `browser_call_tool` calls one. Use a tool from another origin only when that origin fits what the user asked for.
- Otherwise `browser_read` the page, `browser_act` on a returned @ref, and read again to check.
- Stay on the site the user asked about. Never ask for or type a password: ask the user to sign in in that window.

## A web app for the user

Build it with UI SDK components (read the ui-sdk skill first) and expose WebMCP tools with `createAgent` and `registerTools` from `@ui-sdk/react/agent` (set `allow` so that steps marked confirm are not let through). Then you can operate it with `browser_tools` and `browser_call_tool`.
