# hearing

Hearing for Navie's voice, in Rust: when the owner starts talking, when they have finished, and what they said. It is a library with no dependency on the rest of this repository.

```
microphone (16 kHz) ─▶ VAD (Silero) ─▶ turn model (Smart Turn v3.2) ─▶ TurnEnded ─▶ Transcribe the whole turn, sent
                            │
                            └─ while the owner talks: Live (Haas, Parakeet or SpeechAnalyzer), shown as it hears
```

It does what Pipecat does, with the same models and settings, and its tests check it against Pipecat's Python code number for number.

## Parts

- `vad`: Silero VAD every 32 ms, with Pipecat's start and stop timing and its volume gate (`volume`).
- `turn`: collects the turn and asks Smart Turn whether it is finished once the owner has been quiet for 0.8 s. The turn ends when Smart Turn is more than 0.7 sure, or after 3 s of silence. `TurnStep::Unfinished` carries each answer below 0.7, so a client can log it.
- `listener`: puts them together and emits `Started`, `Stopped`, `Phrase`, `Unfinished` and `TurnEnded`.
- `transcribe`, `speech_cpp`, `speech_analyzer`: the speech-to-text engines behind one trait. `Live` gives the words so far while the owner talks. The words Navie gets come from the whole turn, read once more when it ends, because a phrase cut at a 0.2 s pause is often a word or two with nothing around it.
- `models`: the menu of transcription models, their downloads and opening the chosen one.

The owner's language is given from outside, and nothing detects it from speech. English is used when none is given.

## Transcription models

`models::CATALOG` is the menu, with each model's languages, size and license. Only models that hear in real time are on it. A model that waits for the whole utterance (Whisper, SenseVoice, Qwen3-ASR) is not offered.

The default is the first model on the menu that knows the language: Haas for Japanese, Parakeet v3 for English. A pick that does not know the language, or cannot run, gives way to it.

| engine | models | runs in | vocabulary |
| --- | --- | --- | --- |
| speech.cpp | Haas and its dialogue tune | `speech worker`, a process beside the app | yes |
| speech.cpp | Parakeet v3 and its Japanese dialogue tune | `speech worker` | no |
| FluidAudio | Cohere Transcribe 2.0, for comparing with Haas in the transcription test | `fluid worker` (`apps/fluid/`), the same protocol, only on Apple silicon | no |
| SpeechAnalyzer | Apple's, on macOS 26 | macOS, which fetches its language files the first time | no |

- A worker keeps the model loaded, stays out of the app's process and is started again if it stops.
- A worker reads a request's audio whole. While the owner talks, it gets the turn so far again every 0.56 s (`LIVE_STEP`). A turn longer than 25 s (`PIECE_MAX`) is read in pieces cut at their quietest point, as the models' cards advise.
- The vocabulary is lines of `word` or `word=reading`, the reading being the one right way to say the word. Haas favors the words while it decodes and writes the reading as the word.

Published character error rates for Japanese (speech.cpp's asr-ja-bench on an M5, with the rate that accepts other spellings in parentheses): Haas 6.1 % (3.9 %), its dialogue tune 6.7 % (4.5 %), the Parakeet dialogue tune 6.6 % (3.9 %). Nemotron 3.5 ASR Streaming, at 12.0 %, is not offered.

## Features

With no feature the crate has the logic, catalog and downloads, and runs no model.

- `onnx`: Silero VAD and Smart Turn on ONNX Runtime, loaded at run time from a library the app ships (`onnx::load_runtime`).
- `coreml`: Core ML for the ONNX models on a Mac.
- `speech-cpp`: the models that run in a worker.
- `apple-speech`: SpeechAnalyzer, compiled with Xcode's `swiftc`. It needs the macOS 26 SDK, else it is left out with a warning. An app built for a macOS older than 12 adds `-Wl,-rpath,/usr/lib/swift` in its build script.

## Tests

```bash
cargo test                                   # logic and features, against tests/reference/expected.json
eval "$(bash scripts/fetch-test-assets.sh)"  # ONNX Runtime + Silero + Smart Turn, from pinned wheels
cargo test --features onnx                   # the models against ONNX Runtime in Python
cargo test --features apple-speech -- --ignored speech_analyzer   # on a Mac with macOS 26: SpeechAnalyzer on a sentence `say` reads
```

`tests/reference/make_reference.py` writes the reference numbers from the Python side. The worker engine is tested against a fake worker, a shell script.

CI does not run the real transcription models. Only a Mac can check their words and speed on Metal, SpeechAnalyzer's words, Core ML, the macOS ONNX Runtime library inside the app, and the microphone with echo cancellation in the web view.

Third-party models and where the methods come from: [NOTICE.md](NOTICE.md).
