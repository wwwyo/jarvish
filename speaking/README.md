# speaking

Jarvis's voice, in Rust: text in, a WAV file out, from the engine the owner chose. It is a library with no dependency on the rest of this repository.

| id | engine | languages | voices |
| --- | --- | --- | --- |
| `say` (default) | macOS `say` | whichever voices are installed | System Settings > Accessibility > Spoken Content > System voice > Manage Voices |
| `aivisspeech` | AivisSpeech Engine on this Mac (`127.0.0.1:10101`) | ja | models the owner downloads (`.aivmx`), installed with `aivis::AivisModels` |
| `voicevox` | VOICEVOX Engine on this Mac (`127.0.0.1:50021`) | ja | VOICEVOX's own |

The owner installs and starts AivisSpeech or VOICEVOX themselves; this crate only talks to an engine on `127.0.0.1` and refuses any other address.

What the app calls:

- `ENGINES`: the menu. `EngineInfo::supports(language)` greys out an engine that does not speak the chosen language, and `engine_for(chosen, language)` falls back to `say` for it.
- `EngineInfo::open()`, then `Speak::voices()` for the voice list and `Speak::synthesize(text, voice)` for a WAV file. `voice_for(voices, chosen, language)` picks the chosen voice, or the first one in the language. `say` lists its voices in the usual order, not by name (`say::usual_order`): the voice macOS speaks each language with first (Samantha for English, Kyoko for Japanese, its Premium or Enhanced download ahead of the plain one), then the other plain voices, then the character voices (Eddy, Flo, Grandma…) and the novelty ones. A Mac without that voice starts with its other plain voices. The settings window shows the list in the same order, so its first entry is the one used when none is picked.
- `aivis::AivisModels`: `installed()`, `install_file(path)` for a `.aivmx` the owner picked, `install_url(url)`, `uninstall(uuid)`.

The app plays the WAV in its web view, where the microphone is open: the browser's echo cancellation then knows what is being played, and the page can draw its volume. Stopping Jarvis is stopping that playback.

The language is the owner's setting, the same one transcription uses (the Mac's language until they pick one).

```bash
cargo test   # the engines' calls against a fake local server; say's arguments and voice list
```

Only a Mac can check `say` itself, and a running AivisSpeech or VOICEVOX.
