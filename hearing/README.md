# hearing

Hearing for Jarvis's voice, in Rust: when the owner starts talking, when they have finished, and what they said. It is a library with no dependency on the rest of this repository, so the desktop app can use it and it could live on its own.

```
microphone (16 kHz) ─▶ VAD (Silero) ─▶ turn model (Smart Turn v3.2) ─▶ TurnEnded ─▶ Transcribe the whole turn, sent
                            │
                            └─ while the owner talks: Live (Haas, Parakeet or SpeechAnalyzer), shown as it hears
```

It does what Pipecat does, with the same models and settings, and checks itself against Pipecat's Python code number for number.

## Parts

- `vad`: Silero VAD every 32 ms, with Pipecat's start and stop timing (0.2 s each) and its volume gate (`volume`, BS.1770 loudness).
- `turn`: collects the turn, cuts it into phrases at each pause, asks Smart Turn whether it is finished once the owner has been quiet for 0.8 s (Pipecat's speech timeout), ends it when Smart Turn is more than 0.7 sure, and ends it anyway after 3 s of silence. Each answer below 0.7 comes out as `TurnStep::Unfinished`, with the probability and the silence, so a client can log it. Smart Turn sees the last 8 s as Whisper features (`mel`).
- `listener`: puts them together and emits `Started`, `Stopped`, `Phrase`, `Unfinished` and `TurnEnded`. Like Pipecat's segmented speech-to-text, each pause (0.2 s) gives a `Phrase`, the talk since the last one, to transcribe at once, so the words show while the owner goes on; the turn's words are its phrases' words, and `TurnEnd::rest` holds any talk not yet given as one.
- `transcribe`, `speech_cpp`, `speech_analyzer`: the speech-to-text engines behind one trait. Each also hears while the owner talks and gives a `Live` (`Transcribe::live`): the words so far, shown as they talk in place of the phrases' words. An engine that says so (`Transcribe::whole_turns`, all of them now) has the turn's words from the whole turn, transcribed once when it ends, and its phrases are not transcribed: cut at a pause of 0.2 s, a phrase is often a word or two, heard with nothing around it.
- `models`: the menu of transcription models, their downloads and opening the chosen one.

## Language

The language is given from outside (the owner's choice, or the Mac's language until they make one); nothing detects it from speech. English (`en`) is used when none is given (`DEFAULT_LANGUAGE`). The same choice goes to transcription (`Transcribe::set_language`).

## Transcription models

The settings offer a fixed menu (`models::CATALOG`), like Hex's model picker: each model has a name, the languages it knows, accuracy and speed out of five, and its size. Only models that can hear in real time are on it: a model that must wait for the whole utterance before it says anything (Whisper, SenseVoice, Qwen3-ASR) is not offered.

| id | engine | languages | disk |
| --- | --- | --- | --- |
| `haas-ja-v1.0` (default for ja) | Haas ja v1.0 616M (Q8_0) on speech.cpp | ja | 656 MB |
| `parakeet-tdt-0.6b-v3` (default for en and the rest) | NVIDIA Parakeet TDT 0.6B v3 (F16) on speech.cpp | 25 European languages, en among them | 1,255 MB |
| `haas-ja-v1.0-dialogue` | Haas, DeNA's voice dialogue tune | ja | 656 MB |
| `parakeet-tdt_ctc-0.6b-ja-dialogue` | Parakeet TDT-CTC 0.6B, DeNA's Japanese dialogue tune | ja | 661 MB |
| `cohere-transcribe-2.0-nano` | Cohere Transcribe 2.0 Nano (Core ML, q8) on FluidAudio | 14 languages, ja and en among them | 530 MB |
| `cohere-transcribe-2.0` | Cohere Transcribe 2.0 (Core ML, f16) on FluidAudio | the same 14 | 4,255 MB |
| `apple-speech-analyzer` | Apple's SpeechAnalyzer (macOS 26) | en, ja | none: built into macOS |

Until the owner picks one, the model is the first on the menu that knows the chosen language (`models::default_model`): Haas for Japanese, Parakeet v3 for English. A pick that does not know the language, or cannot run, gives way to that default too.

The speech.cpp models run in a `speech worker` process of [speech.cpp](https://github.com/nyosegawa/speech.cpp), the program the app ships beside itself (`OpenOptions::speech_program`): the crate speaks its JSON Lines protocol on the worker's stdin and stdout (`speech_worker`), so speech.cpp's ggml stays out of the app's process. The worker keeps the model loaded and is started again if it stops. It reads a request's audio whole, so while the owner talks the crate sends it the turn so far again each time 0.56 s more has come (`speech_cpp::LIVE_STEP`), as speech.cpp's own realtime server does; these models read an utterance in a few hundredths of a second, so the words keep up with the voice. When the turn ends it is read once more, whole, for the words Jarvis gets (Haas: a median of 0.042 s an utterance on an M5). A turn longer than 25 s is read in pieces of 15 to 25 s, each cut at its quietest 0.2 s (`speech_cpp::PIECE_MAX`), as the models' cards advise for more than about 30 s; while the owner talks, a piece that can no longer change is read once and kept. The published numbers for Japanese (speech.cpp's asr-ja-bench on an M5, character error rate, each utterance heard whole, with the rate that accepts other spellings of the same words in parentheses): Haas 6.1 % (3.9 %), its dialogue tune 6.7 % (4.5 %), the Parakeet dialogue tune 6.6 % (3.9 %); Nemotron 3.5 ASR Streaming, at 12.0 %, is not offered. Parakeet v3 has a WER of 8.8 % on FLEURS English.

Haas takes the owner's vocabulary (the `vocabulary` given to `Transcribe::transcribe` and `Live`, the app's word list as lines of `word=reading,reading`) as speech.cpp's `keywords`: the words are favoured while it decodes and the listed readings are written as the word. Lines that are not well formed are left out and the list is cut at 1,000 characters at a line end. A model whose worker takes a `prompt` instead would get the words as one; Parakeet takes neither, so for it the vocabulary works only where the app corrects the transcript.

The Cohere models are there to be measured against Haas in the transcription test; neither is a default. They run in `fluid worker <model folder>` (`OpenOptions::fluid_program`), a Swift program in `fluid/` at the repository's root built on [FluidAudio](https://github.com/FluidInference/FluidAudio) 0.18.7 (`CoherePipeline`), which speaks the same worker protocol, so `speech_cpp` drives it unchanged (`SpeechCpp::named`). A Cohere model is many files (a Core ML encoder and decoder and the vocabulary), each downloaded and checked against its own SHA-256 (`ModelFile`); the worker opens the folder. It takes no vocabulary and runs only on Apple silicon.

SpeechAnalyzer has nothing to download here: macOS fetches its language files itself the first time a language is opened, which can take a while. It is on the menu everywhere, but `ModelInfo::unavailable` says why it cannot run (`needs-macos-26`, `not-on-this-mac`, `not-in-this-build`), and then it does not count as installed. It hears while the owner talks (`Live`, with the system's volatile guess at the end) and takes no vocabulary.

What the app calls:

- `ModelStore::new(folder).list()`: every model with whether it is downloaded.
- `ModelStore::download(id, &mut fetch, &mut progress)`: downloads through the app's HTTP client (`Fetch`), reports progress, can be cancelled, and checks every file against the checksum in the catalog before the model counts as installed. A failed or cancelled download leaves nothing behind.
- `ModelStore::remove(id)`.
- `ModelStore::open(id, language, &options)`: the chosen model as a `Box<dyn Transcribe>`.

Which model is chosen is the owner's setting, kept by the app (`default_model(language)` until they pick one). A model that does not know the chosen language is refused, so the settings can grey it out with `ModelInfo.languages.supports(language)`.

## Features

| feature | adds |
| --- | --- |
| (none) | the logic, features, catalog and downloads; no models run |
| `onnx` | Silero VAD and Smart Turn on ONNX Runtime, loaded at run time from a library the app ships (`onnx::load_runtime`) |
| `coreml` | Core ML for the ONNX models on a Mac (`Provider::CoreMl`) |
| `speech-cpp` | the speech.cpp models, run by a `speech worker` process (adds `serde_json`) |
| `apple-speech` | SpeechAnalyzer on a Mac: `build.rs` compiles `swift/SpeechAnalyzer.swift` with Xcode's `swiftc` and links it; needs the macOS 26 SDK (Xcode 26), else it is left out with a warning. A binary built for a macOS older than 12 names the system's Swift libraries by `@rpath`, so an app that links this crate adds `-Wl,-rpath,/usr/lib/swift` in its build script |

## Tests

```bash
cargo test                                   # logic and features, against tests/reference/expected.json
eval "$(bash scripts/fetch-test-assets.sh)"  # ONNX Runtime + Silero + Smart Turn, from pinned wheels
cargo test --features onnx                   # the models against ONNX Runtime in Python
cargo test --features apple-speech -- --ignored speech_analyzer   # on a Mac with macOS 26: SpeechAnalyzer on a sentence `say` reads
```

`tests/reference/make_reference.py` writes the reference numbers from the Python side (Pipecat's features, pyloudnorm, ONNX Runtime). CI runs `fmt`, `clippy` with every feature, and both test runs on Linux, and builds the Swift part with `clippy` and `cargo test --features apple-speech` on a macOS 26 runner.

The speech.cpp engine is tested against a fake worker (a shell script); the real models are not run in CI.

Only a Mac can check: the speech.cpp models' words and speed on Metal, SpeechAnalyzer's words (it downloads the system's language files), Core ML, the macOS ONNX Runtime library inside the app, and the microphone with echo cancellation in the web view.

Third-party models and where the methods come from: [NOTICE.md](NOTICE.md).
