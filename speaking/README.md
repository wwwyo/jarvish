# speaking

Jarvis's voice, in Rust: text in, a WAV file out, from the engine the owner chose. It is a library with no dependency on the rest of this repository.

| id | engine | languages | voices |
| --- | --- | --- | --- |
| `say` (default) | macOS `say` | whichever voices are installed | System Settings > Accessibility > Spoken Content > System voice > Manage Voices |
| `sbv2` | Style-Bert-VITS2, read in this crate (feature `sbv2`) | ja | voices the owner downloads in the settings window (`sbv2::VoiceStore`) |
| `aivisspeech` | AivisSpeech Engine on this Mac (`127.0.0.1:10101`) | ja | models the owner downloads (`.aivmx`), installed with `aivis::AivisModels` |
| `voicevox` | VOICEVOX Engine on this Mac (`127.0.0.1:50021`) | ja | VOICEVOX's own |

`sbv2` needs no other app. A sentence goes through jpreprocess (its readings and accents, from the naist-jdic dictionary), a Japanese DeBERTa (BERT features per character) and the voice, both models on ONNX Runtime, the library the hearing crate already loads; the app hands over its environment (`Sbv2::new(store, environment)`). Its downloads, each checked against a pinned SHA-256 and kept only when it matches:

| download | size | licence |
| --- | --- | --- |
| BERT (`ku-nlp/deberta-v2-large-japanese-char-wwm`, ONNX, fp16) and its vocabulary, with the first voice | 653 MB | CC BY-SA 4.0 |
| naist-jdic for jpreprocess, with the first voice | 16 MB | BSD-3-Clause |
| each voice (`sbv2::VOICES`: JVNV F1, F2, M2 as `.aivmx`) | 76 MB | CC BY-SA 4.0 (JVNV corpus) |

The settings window shows each voice's licence before it is downloaded. Removing the last voice removes the BERT and the dictionary too.

The owner installs and starts AivisSpeech or VOICEVOX themselves; this crate only talks to an engine on `127.0.0.1` and refuses any other address.

What the app calls:

- `ENGINES`: the menu. `EngineInfo::supports(language)` greys out an engine that does not speak the chosen language, and `engine_for(chosen, language)` falls back to `say` for it.
- `EngineInfo::open()`, then `Speak::voices()` for the voice list and `Speak::synthesize(text, voice)` for a WAV file. `voice_for(voices, chosen, language)` picks the chosen voice, or the first one in the language. `say` lists its voices in the usual order, not by name (`say::usual_order`): the voice macOS speaks each language with first (Samantha for English, Kyoko for Japanese, its Premium or Enhanced download ahead of the plain one), then the other plain voices, then the character voices (Eddy, Flo, Grandma…) and the novelty ones. A Mac without that voice starts with its other plain voices. The settings window shows the list in the same order, so its first entry is the one used when none is picked.
- `aivis::AivisModels`: `installed()`, `install_file(path)` for a `.aivmx` the owner picked, `install_url(url)`, `uninstall(uuid)`.

The app plays the WAV in its web view, where the microphone is open: the browser's echo cancellation then knows what is being played, and the page can draw its volume. Stopping Jarvis is stopping that playback.

The language is the owner's setting, the same one transcription uses (the Mac's language until they pick one).

```bash
cargo test                                   # the engines' calls against a fake local server; say's arguments and voice list
source <(bash scripts/fetch-test-assets.sh)  # ONNX Runtime and naist-jdic, pinned, into target/assets
cargo test --features sbv2                   # readings and accents, and a sentence through stand-in models (tests/stand-ins)
```

The stand-ins (`tests/stand-ins/make.py`) have the real models' inputs and outputs, so the tests check the reading and the plumbing, not the voice. Only a Mac can check `say` itself, a running AivisSpeech or VOICEVOX, and how an `sbv2` voice sounds.
