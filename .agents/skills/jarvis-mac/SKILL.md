---
name: jarvis-mac
description: How to work on the user's Mac and in web pages with open_url and the mac_ and field_ tools (Cua Driver), and how to build a web app Jarvis can operate. Read it before operating an app or a page.
---

# The user's Mac and web pages

`what` on a step is the phrase the card shows, in the user's language ("press the send button on the mail").

The mac_ tools are Cua Driver's. By default they act in the background: they do not move the user's pointer or take the keyboard focus, so the user can keep working while Jarvis does. `mac_bring_to_front` and `delivery_mode: "foreground"` do take the focus; use them only when a background step did not work, and say so.

## Showing the user a page (open_url)

- When the user asks to open or see a page ("open example.com", "show me localhost:3000"), open it with `open_url` (and app for a browser other than the default). The mac_browser_ tools are only for pages Jarvis reads or operates itself.

## Apps and windows

- To open an app the user names in their own words ("カレンダー", "the chat app"), find it in `mac_list_apps` and pass its name or bundle_id to `mac_launch_app`.
- `mac_list_windows` gives each window's pid and window_id, which the other tools take. Always name the window to act in: steps on the whole desktop are refused. `mac_bring_to_front` brings one forward; `mac_set_window_frame` moves and resizes it (`mac_get_screen_size` gives the screen to fit it in).
- `mac_app_quit` quits normally; the app asks about saving itself.

## Working inside an app

- `mac_get_window_state` reads a window: an accessibility tree whose actionable rows are numbered, and a picture of it. A row's element_token is `<snapshot_id>:<row>`.
- Act on a token with `mac_click`, `mac_type_text`, `mac_set_value`, `mac_press_key`, `mac_hotkey`, `mac_scroll` or `mac_invoke_menu`. For several steps in one window, use `mac_run_steps`, which can read what changed in the same call.
- Tokens go stale when the window changes: read it again before the next step. When the tree does not say enough, look at the picture, or `mac_zoom` into part of it.
- `mac_get_guide` gives Cua Driver's own guide to a topic, when a tool refuses and says why.

## The text the user is writing (field_)

- When the user asks to change what they are writing in another app ("さっきの文を丁寧にして", "make it shorter", "戻して"), `field_read` the field, then `field_replace` it with the whole new text. Keep their line breaks; nothing is sent. To undo, write back the text read before.

## Pages Jarvis works in (mac_browser_)

They work in the user's own running Chrome, where they are already signed in, through Chrome's DevTools connection.

1. Find the Chrome window with `mac_list_windows`, then `mac_get_browser_state` with its pid and window_id. It gives a target_id and tab ids.
2. If it refuses because the browser is not attached yet, call `mac_browser_prepare` with that pid and window_id and strategy `{"kind": "existing_profile"}`, then `mac_get_browser_state` again. The user may have to allow the connection in Chrome.
3. `mac_get_browser_state` with target_id and tab_id reads the page as a snapshot with refs. Act on a ref with `mac_browser_click`, `mac_browser_type`, `mac_browser_select` or `mac_browser_pointer`; `mac_browser_navigate` opens another URL in that tab. Read again to check: refs go stale when the page changes.

- Work only in the tab the task is about, and stay on the site the user asked about. Never ask for or type a password: ask the user to sign in in that window.

## A web app for the user

Build it with UI SDK components (read the ui-sdk skill first): each part has a role and a name, so Jarvis reads and operates it with the mac_browser_ tools like any page.
