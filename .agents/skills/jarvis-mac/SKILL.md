---
name: jarvis-mac
description: How to work on the user's Mac and in web pages with open_url and the agent_desktop_, field_ and browser_ tools, and how to build a web app Jarvis can operate. Read it before operating an app or a page.
---

# The user's Mac and web pages

`what` on a step is the phrase the card shows, in the user's language ("press the send button on the mail").

## Showing the user a page (open_url)

- When the user asks to open or see a page ("open example.com", "show me localhost:3000"), open it with `open_url` (and app for a browser other than the default), then arrange the windows with `agent_desktop_window` if needed. The browser_ tools are only for pages Jarvis reads or operates itself.

## Apps and windows (agent_desktop_)

- To open an app the user names in their own words ("カレンダー", "the chat app"), find it in `agent_desktop_list` `installed` (`name`, and `shown`, the name the Mac shows) and pass its `name` to `agent_desktop_launch`.
- `agent_desktop_window` places a window in an area of a display (`place`, display 0 is the main one), or focuses, minimizes, maximizes, restores, moves or resizes it. Choose the window by app, by windowId from `agent_desktop_list`, or by title.
- To work inside an app: `agent_desktop_read` it, pass a returned @ref to `agent_desktop_act`, then `agent_desktop_read` again to check what happened. Refs go stale when the screen changes.
- `agent_desktop_quit` quits normally; the app asks about saving itself.

## The text the user is writing (field_)

- When the user asks to change what they are writing in another app ("さっきの文を丁寧にして", "make it shorter", "戻して"), `field_read` the field, then `field_replace` it with the whole new text. Keep their line breaks; nothing is sent. To undo, write back the text read before.

## Pages in the user's Chrome (browser_)

Jarvis's Chrome extension works in the user's own Chrome, where they are already signed in. When a tool says it is not connected, ask the user to open Chrome, or to load the extension as the settings window shows.

- `browser_open` opens a page in Jarvis's tab (in the tab group "Jarvis"), reusing it. `browser_close` closes it. Jarvis operates only that tab.
- Use the page's WebMCP tools first: `browser_tools` lists them (with a tool name, its input), `browser_call_tool` calls one. Use a tool from another origin only when that origin fits what the user asked for.
- Otherwise `browser_read` the page, `browser_act` on a returned ref, and read again to check. Refs go stale when the page changes.
- When the user asks about the page they are looking at ("この記事を要約して", "what does this page say"), `browser_read` with tab `front` reads the tab in front in their Chrome. It is read only: to operate that page, open it with `browser_open`.
- When the user takes the page back (they close the debugger bar), stop and wait for them.
- Stay on the site the user asked about. Never ask for or type a password: ask the user to sign in in Jarvis's tab.

## A web app for the user

Build it with UI SDK components (read the ui-sdk skill first) and expose WebMCP tools with `createAgent` and `registerTools` from `@ui-sdk/react/agent` (set `allow` so that steps marked confirm are not let through). Then you can operate it with `browser_tools` and `browser_call_tool`.
