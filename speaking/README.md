# speaking

Jarvis's voice, in Rust: text in, a WAV file out, from the engine the owner chose. It is a library with no dependency on the rest of this repository.

| id | engine | languages | voices |
| --- | --- | --- | --- |
| `say` (default) | macOS `say` | whichever voices are installed | System Settings > Accessibility > Spoken Content > System voice > Manage Voices |
| `qwen3-tts` | Qwen3-TTS 0.6B CustomVoice (Q8_0, 1.2 GB) on speech.cpp | en, ja, ko, zh, de, fr, ru, pt, es, it | its nine speakers, in any of its languages (`ja/ono_anna`) |
| `irodori-tts` | Irodori-TTS 866M MF (F16, 1.9 GB) on speech.cpp | ja | four voices described in words (two female, two male) |

The speech.cpp engines run in a `speech worker` process of [speech.cpp](https://github.com/nyosegawa/speech.cpp), which the app ships beside itself; the crate speaks its JSON Lines protocol (`speech_worker`) and starts the worker when the voice is prepared. `Speak::alive` says when a worker has stopped (it crashed, or could not start), so the app can read with `say` for a while rather than start it again for every sentence. Each engine has one model, downloaded in the settings window over the app's HTTP client and checked by SHA-256 (`speech_cpp::Store`); until it is, the engine cannot open, and the app speaks with `say`. Qwen3-TTS takes no speed, so its speed is the app's playback; Irodori-TTS does. The published numbers (speech.cpp's tts-ja-bench on an M5): Qwen3-TTS 0.6B 3.7 times real time, first audio after 0.03 s; Irodori-TTS 9.0 times, after 0.16 s. Licenses: speech.cpp MIT; Qwen3-TTS Apache-2.0; Irodori-TTS MF MIT with ethical restrictions (no cloning a voice without consent, no deepfakes). Irodori's large model is under Gemma's terms and is not offered.

What the app calls:

- `ENGINES`: the menu. `EngineInfo::supports(language)` greys out an engine that does not speak the chosen language, and `engine_for(chosen, language)` falls back to `say` for it.
- `EngineInfo::open()`, then `Speak::voices()` for the voice list and `Speak::synthesize(text, voice)` for a WAV file. `voice_for(voices, chosen, language)` picks the chosen voice, or the first one in the language. `say` lists its voices in the usual order, not by name (`say::usual_order`): the voice macOS speaks each language with first (Samantha for English, Kyoko for Japanese, its Premium or Enhanced download ahead of the plain one), then the other plain voices, then the character voices (Eddy, Flo, Grandma…) and the novelty ones. A Mac without that voice starts with its other plain voices. The settings window shows the list in the same order, so its first entry is the one used when none is picked.

The app plays the WAV in its web view, where the microphone is open: the browser's echo cancellation then knows what is being played, and the page can draw its volume. Stopping Jarvis is stopping that playback.

The language is the owner's setting, the same one transcription uses (the Mac's language until they pick one).

```bash
cargo test   # the speech.cpp engines against a fake speech worker; say's arguments and voice list
```

Only a Mac can check `say` itself and the speech.cpp voices on Metal.
