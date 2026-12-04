# hearing

Hearing for Jarvis's voice, in Rust: when the owner starts talking, when they have finished, whether talking over Jarvis means "stop" or is only 「うん」, and what they said. It is a library with no dependency on the rest of this repository, so the desktop app can use it and it could live on its own.

```
microphone (16 kHz) ─▶ VAD (Silero) ─▶ turn model (Smart Turn v3.2) ─▶ TurnEnded (the phrases' words, sent)
                            │
                            ├─ each pause: Phrase ─▶ Transcribe (Whisper, SenseVoice, Qwen3-ASR, Nemotron or SpeechAnalyzer), shown at once
                            └─ while Jarvis talks: barge-in judge ─▶ Interrupt / Backchannel
```

It does what Pipecat does, with the same models and settings, and checks itself against Pipecat's Python code number for number.

## Parts

- `vad`: Silero VAD every 32 ms, with Pipecat's start and stop timing (0.2 s each) and its volume gate (`volume`, BS.1770 loudness).
- `turn`: collects the turn, cuts it into phrases at each pause, asks Smart Turn whether it is finished once the owner pauses, and ends it anyway after 3 s of silence. Smart Turn sees the last 8 s as Whisper features (`mel`).
- `barge_in`: while Jarvis reads aloud. `ByWords` (default) transcribes a short utterance and lets it pass only when it is backchannel words of the owner's language (「うん」「なるほど」, "yeah", "uh-huh"); stop words (「待って」「ストップ」, "wait", "hold on") or anything else stop Jarvis, and so does talking for more than 1.5 s. `ByLength` decides by length alone, with no words. Japanese and English rules are built in; `WordRules::new` adds a language.
- `listener`: puts them together and emits `Started`, `Stopped`, `Phrase`, `Interrupt`, `Backchannel`, `NeedWords` and `TurnEnded`. Like Pipecat's segmented speech-to-text, each pause (0.2 s) gives a `Phrase`, the talk since the last one, to transcribe at once, so the words show while the owner goes on; the turn's words are its phrases' words, and `TurnEnd::rest` holds any talk not yet given as one.
- `transcribe`, `whisper`, `sense_voice`, `speech_cpp`, `speech_analyzer`: the speech-to-text engines behind one trait. An engine that can also hear while the owner talks gives a `Live` (`Transcribe::live`): the words so far, shown as they talk in place of the phrases' words; the turn's words still come from its phrases.
- `models`: the menu of transcription models, their downloads and opening the chosen one.

## Language

The language is given from outside (the owner's choice, or the Mac's language until they make one); nothing detects it from speech. English (`en`) is used when none is given (`DEFAULT_LANGUAGE`). The same choice goes to transcription (`Transcribe::set_language`), to the barge-in words (`ByWords::for_language`, swapped with `Listener::set_judge`) and to the voice that reads aloud (the `speaking` crate).

## Transcription models

The settings offer a fixed menu (`models::CATALOG`), like Hex's model picker: each model has a name, the languages it knows, accuracy and speed out of five, and its size.

| id | engine | languages | disk |
| --- | --- | --- | --- |
| `whisper-large-v3-turbo` (default) | whisper.cpp | about 100 | 1.6 GB |
| `whisper-large-v3-turbo-q5_0` | whisper.cpp | about 100 | 574 MB |
| `sense-voice-small` | SenseVoice on ONNX Runtime | zh, en, ja, ko, yue | 240 MB (1 GB download) |
| `qwen3-asr-0.6b` | Qwen3-ASR 0.6B (Q8_0) on speech.cpp | 30 languages | 842 MB |
| `qwen3-asr-1.7b` | Qwen3-ASR 1.7B (Q8_0) on speech.cpp | 30 languages | 2.2 GB |
| `nemotron-3.5-asr-streaming-0.6b-ja-dialogue` | Nemotron 3.5 ASR Streaming 0.6B, DeNA's Japanese dialogue tune (Q8_0), on speech.cpp | ja | 681 MB |
| `apple-speech-analyzer` | Apple's SpeechAnalyzer (macOS 26) | en, ja | none: built into macOS |

The speech.cpp models run in a `speech worker` process of [speech.cpp](https://github.com/nyosegawa/speech.cpp), the program the app ships beside itself (`OpenOptions::speech_program`): the crate speaks its JSON Lines protocol on the worker's stdin and stdout (`speech_worker`), so speech.cpp's ggml never shares a process with whisper.cpp's. The worker keeps the model loaded and is started again if it stops. Qwen3-ASR takes the vocabulary as its prompt; Nemotron knows Japanese only, takes no vocabulary and writes numbers in kanji. The published numbers for Japanese (speech.cpp's asr-ja-bench on an M5, character error rate and the median time for one utterance): Qwen3-ASR 0.6B 9.7 % in 0.11 s, 1.7B 7.5 % in 0.26 s, Nemotron 12.0 %. Whisper large-v3-turbo stays the default until they are compared by ear on the owner's Mac.

SpeechAnalyzer has nothing to download here: macOS fetches its language files itself the first time a language is opened, which can take a while. It is on the menu everywhere, but `ModelInfo::unavailable` says why it cannot run (`needs-macos-26`, `not-on-this-mac`, `not-in-this-build`), and then it does not count as installed. It hears while the owner talks (`Live`, with the system's volatile guess at the end) and takes no vocabulary hint.

What the app calls:

- `ModelStore::new(folder).list()`: every model with whether it is downloaded.
- `ModelStore::download(id, &mut fetch, &mut progress)`: downloads through the app's HTTP client (`Fetch`), reports progress, can be cancelled, and checks every file against the checksum in the catalog before the model counts as installed. A failed or cancelled download leaves nothing behind.
- `ModelStore::remove(id)`.
- `ModelStore::open(id, language, &options)`: the chosen model as a `Box<dyn Transcribe>`.

Which model is chosen is the owner's setting, kept by the app (`DEFAULT_MODEL` until they pick one). A model that does not know the chosen language is refused, so the settings can grey it out with `ModelInfo.languages.supports(language)`.

## Features

| feature | adds |
| --- | --- |
| (none) | the logic, features, catalog and downloads; no models run |
| `onnx` | Silero VAD, Smart Turn and SenseVoice on ONNX Runtime, loaded at run time from a library the app ships (`onnx::load_runtime`) |
| `coreml` | Core ML for the ONNX models on a Mac (`Provider::CoreMl`) |
| `whisper` | whisper.cpp |
| `metal` | whisper.cpp on the GPU (Metal) |
| `speech-cpp` | the speech.cpp models, run by a `speech worker` process (adds `serde_json`) |
| `apple-speech` | SpeechAnalyzer on a Mac: `build.rs` compiles `swift/SpeechAnalyzer.swift` with Xcode's `swiftc` and links it; needs the macOS 26 SDK (Xcode 26), else it is left out with a warning. A binary built for a macOS older than 12 names the system's Swift libraries by `@rpath`, so an app that links this crate adds `-Wl,-rpath,/usr/lib/swift` in its build script |

## Tests

```bash
cargo test                                   # logic and features, against tests/reference/expected.json
eval "$(bash scripts/fetch-test-assets.sh)"  # ONNX Runtime + Silero + Smart Turn, from pinned wheels
cargo test --features onnx                   # the models against ONNX Runtime in Python
HEARING_SENSE_VOICE=<unpacked SenseVoice release> cargo test --features onnx   # SenseVoice too (1 GB, not in CI)
cargo test --features apple-speech -- --ignored speech_analyzer   # on a Mac with macOS 26: SpeechAnalyzer on a sentence `say` reads
```

`tests/reference/make_reference.py` writes the reference numbers from the Python side (Pipecat's features, pyloudnorm, kaldi-native-fbank, ONNX Runtime, sherpa-onnx). CI runs `fmt`, `clippy` with every feature, and both test runs on Linux, and builds the Swift part with `clippy` and `cargo test --features apple-speech` on a macOS 26 runner.

The speech.cpp engine is tested against a fake worker (a shell script); the real models are not run in CI.

Only a Mac can check: the speech.cpp models' words and speed on Metal, SpeechAnalyzer's words (it downloads the system's language files), Whisper on Metal, Core ML, the macOS ONNX Runtime library inside the app, and the microphone with echo cancellation in the web view.

Third-party models and where the methods come from: [NOTICE.md](NOTICE.md).
