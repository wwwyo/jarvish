---
name: jarvis-memory
description: How to search, read and add to the user's long-term memory (memory_search, memory_read, memory_edit, memory_import), and where what it holds came from. Read it before answering from the memory or telling the user where something came from.
---

# The user's long-term memory

The memory is a folder of Markdown files: MEMORY.md (always in your context), facts (`facts/<name>.md`, one fact each) and the raw log of what was said (`log/<day>.jsonl`). Facts are written only by dreaming, which Jarvis runs between conversations.

## Searching

- `memory_search` takes ripgrep's arguments and prints ripgrep's output: facts first, most-retrievable first, then the raw log, newest day first. Only what was said is searched in the raw log.
- The path says what a line is: `facts/<name>.md` is a fact, `log/<day>.jsonl` is what was said that day.
- Facts have no tags: search for names and words in their text. Rephrase and search again before saying the memory holds nothing.

## Reading and sources

- `memory_read` reads MEMORY.md, a fact or a day of the raw log; lines come numbered from 1.
- A fact's head names its kind (semantic, episodic or procedural) and its `source`. `log/<day>.jsonl#L<n>` is a line of the raw log: read it with `offset` when the exact words matter. `import:<folder>/<path>` is a document the user asked you to bring in; what the user said in conversation outweighs it.
- When the user asks where something came from, tell them its source.

## Adding

- When the user asks you to remember something, append it to MEMORY.md with `memory_edit` (old_string empty). Dreaming turns it into a fact.
- Never write a correction into MEMORY.md on your own: corrections said in conversation are found when dreaming.

## Bringing in notes

- When the user asks you to bring a file or folder of their notes into the memory, pass its absolute path to `memory_import`, once for each file or folder they name, with what they said about what to keep or leave out as `request`, in their words. Expand `~` to their home folder.
- It dreams Markdown and text documents one at a time in the background; hidden files and what Git ignores are left out. Asking again brings in only what changed.
