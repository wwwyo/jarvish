# jarvish

jarvish runs Navie, a personal AI for one owner. What it does, how to try it and where keys go: [README.md](README.md).

Before you change `apps/server/`, read [apps/server/AGENTS.md](apps/server/AGENTS.md). Before you change `apps/desktop/`, read [apps/desktop/AGENTS.md](apps/desktop/AGENTS.md).

## Story

The owner tells Navie whatever comes to mind, by voice or by typing, most of all about what is on their Mac's screen, and understands it, or learns how to do it themselves, from the answer and the frames it returns.

Core actions:

- Ask Navie what something on the screen is, or how to do something there, and get back text and frames — daily, many times
- Answer Navie's questions (allow a step, pick an option) by click or by voice — whenever it asks

## Setup

```bash
mise install
bun install
bun run server                   # Navie on 127.0.0.1:8790 (uses the owner's own Claude Code login)
bun run desktop                  # the desktop app in development
bun run check                    # bun lint, lint:md and bun fmt check; bun run format writes fixes
bun run typecheck
bun run test
bun run build
bun run sidecars                 # the server as one executable, and the programs shipped beside it
bun run desktop:build            # Navie.app (Mac): bun run sidecars, then tauri build with the server built in
bun run desktop:restart          # on the Mac: pull main, install, build, quit Navie and open the new one
bun run signing:setup            # once, on the Mac, by the owner: the certificate every build is signed with
```

- Bun installs the packages and runs the scripts. The server and the tests run on Node. Always use `bun run test` and `bun run build`, because `bun test` and `bun build` are Bun's own runner and bundler.
- Dependencies, Rust crates included, are exact-pinned with a 7-day cooldown on new releases. Only esbuild (`trustedDependencies` in `package.json`) may run install scripts.
- `packages/shared` (`@navie/shared`) is imported by file, as in `@navie/shared/links.ts`.
- `packages/hearing/` is a Rust crate of its own. Run what `ci.yml` runs for it, in its folder. Its [README](packages/hearing/README.md) lists the features and tests.

## Rules

- **Know only this repository.** Docs describe what jarvish is and how to run it. Do not describe or link to the wider Navie plan, other repositories or business matters. Those may point here, never the other way.
- **Never handle secret values.** No keys in the repository, logs or tool output. Write only names and places (environment variables the owner sets).
- **Anything published, deployed or put on DNS is changed by the owner.** Agents write the steps.
- **Outside MCP servers are the owner's.** An agent working here never adds one.
- **No comments in code.** `jarvish/no-comments` warns on each one, and warnings fail `bun run check`. Say it with a name, a type, a test or a lint rule. A quirk of something outside this repository may stay, with `// oxlint-disable-next-line jarvish/no-comments` above it. Rust, CSS and YAML are not linted for it.
- **Each README.md, AGENTS.md and skill file holds at most 2,000 characters**, code blocks, URLs and frontmatter not counted (`bun run lint:md`). Cut what is repeated or obvious. Split a file only when it has two subjects.
- **Docs and everything the model reads are in English.** What the owner reads follows the language picked in the settings window (English or Japanese). Until the owner picks one, it is the Mac's language, or English when that is neither. Navie replies in that language, never in one guessed from what the owner says.

## Skills

Skills live in `.agents/skills/<name>/SKILL.md`, and `.claude/skills/<name>` links to each.

- navie-screen, navie-memory, navie-settings: how Navie uses its own tools. They ship with Navie (`SHIPPED_SKILL_NAMES` in `apps/server/shipped-skills.ts`): the server puts them with the owner's skills, theirs to remove or rewrite, and at start renews each copy the owner has left as it was.
- ui-sdk: UI SDK in `apps/desktop/app/`. It is written for the installed beta. When the version changes, update the skill from the installed docs and types.
