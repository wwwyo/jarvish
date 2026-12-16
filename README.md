<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/jarvish-logo-dark.svg">
    <img src="assets/logo/jarvish-logo.svg" alt="jarvish" height="56">
  </picture>
</h1>

[![CI](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml/badge.svg)](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

jarvish runs Jarvis, a personal AI for one owner, on the owner's Mac. Say or type whatever comes to mind, hands free, and Jarvis answers in text and with frames you can press, then does the work on your Mac.

> **Early.** It runs on an Apple silicon Mac (macOS 13 or later), for one person, on your own Claude subscription or Anthropic API key. You build it from this repository.

Say "every weekday at 8, give me a morning briefing". Jarvis keeps it as a schedule. At 8 it runs on its own and puts the result in the inbox at the right edge of the screen. Anything that would send, post, delete or spend waits there for your yes.

## Features

- **Hands free 🎙️**: the panel at the camera notch always listens.
- **Answers you can press 💬**: Jarvis draws frames with choice buttons, lists and diagrams, one window per subject. A press is your reply.
- **Asks before it acts 🙋**: when a step needs your yes, a card shows at the right edge, and you answer by click or by voice.
- **Works your Mac 🖥️**: it opens apps and pages, arranges windows and operates apps and web pages, each step under an allow, ask or deny policy.
- **Remembers you 🧠**: what you say goes to a memory of Markdown files in Git, and Jarvis recalls it in later conversations.
- **Types what you say ⌨️**: your words go into another app's text field.

## QuickStart

You need an Apple silicon Mac with the Xcode Command Line Tools (`xcode-select --install`), a Claude subscription or an Anthropic API key, [mise](https://mise.jdx.dev/) and Rust ([rustup](https://rustup.rs/)). Build and open the app:

```bash
git clone https://github.com/wwwyo/jarvish.git
cd jarvish
mise install
bun install
bun run desktop:build
open src-tauri/target/release/bundle/macos/Jarvis.app
```

The first-run steps ask for the language, the Claude sign-in or API key, and macOS's microphone and Accessibility permissions. When the black panel hangs from the notch, say something to it.

To keep Accessibility allowed across builds, run `bun run signing:setup` once. To update later, run `bun run desktop:restart`: it pulls `main`, builds, and opens the new Jarvis.

## Where your keys go

- **Claude**: Jarvis signs in as your own Claude Code does. If you pick an Anthropic API key instead, it is kept only in the macOS Keychain.
- **Secrets**: keys you keep in Jarvis (Settings > Secrets, or when Jarvis asks on a card) live only in the macOS Keychain. An MCP server's settings or a frame's fetch names one as `${NAME}`.
- **Judging model**: the model that judges whether words said to Jarvis run a voice command, and reads unclear spoken answers (Jev, by TypeSafe) takes its key in Settings > Judging model, kept in the macOS Keychain like the other secrets.
- **Optional services**: Pi and OpenTelemetry take their keys from environment variables (the model provider's own variable, `OTEL_EXPORTER_OTLP_HEADERS`). Jarvis reads the OpenTelemetry ones from your login shell. It gets Pi's only when you open it from a shell that exports it, not from the Finder or at login.

## License

[MIT](LICENSE). The logo's wordmark is outlined from [Inter](https://github.com/rsms/inter) under the [SIL Open Font License](assets/logo/OFL-Inter.txt).
