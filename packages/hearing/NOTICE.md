# Notices

This crate contains no third-party code or model weights. The models are downloaded or shipped by the app; keep these notices with them.

## Models

- **Silero VAD** (`silero_vad.onnx`): MIT License, Silero Team. https://github.com/snakers4/silero-vad
- **Smart Turn v3.2** (`smart-turn-v3.2-cpu.onnx`): BSD 2-Clause License, Daily. https://github.com/pipecat-ai/smart-turn
- **Haas ja v1.0** (`Haas-616M-ja-v1.0-Q8_0.gguf`): Third Intelligence, under the Apache License 2.0; GGUF by the speech.cpp project. https://huggingface.co/sakasegawa/Haas-ja-v1.0-GGUF
- **Haas ja v1.0, dialogue** (`Haas-616M-ja-dialogue-v1.0-Q8_0.gguf`): Third Intelligence's model fine-tuned for voice dialogue by DeNA, under the Apache License 2.0; GGUF by the speech.cpp project. https://huggingface.co/sakasegawa/Haas-ja-v1.0-dialogue-GGUF
- **Parakeet TDT 0.6B v3** (`parakeet-tdt-0.6B-v3-F16.gguf`): NVIDIA, under CC-BY-4.0; GGUF by the speech.cpp project. https://huggingface.co/sakasegawa/parakeet-tdt-0.6b-v3-GGUF
- **Parakeet TDT-CTC 0.6B, ja-dialogue** (`parakeet-tdt_ctc-0.6B-ja-dialogue-Q8_0.gguf`): NVIDIA's model fine-tuned on Japanese dialogue by DeNA, under CC-BY-4.0; GGUF by the speech.cpp project. https://huggingface.co/sakasegawa/parakeet-tdt_ctc-0.6b-ja-dialogue-GGUF
- **Cohere Transcribe 2.0 Nano** (`cohere_encoder_v3.mlmodelc`, `cohere_decoder_cache_external_v4.mlmodelc`, `vocab.json`, q8): Cohere, under the Apache License 2.0; Core ML by FluidInference. https://huggingface.co/FluidInference/cohere-transcribe-2.0-nano-coreml
- **Cohere Transcribe 2.0** (the same files, f16): Cohere, under the Apache License 2.0; Core ML by FluidInference. https://huggingface.co/FluidInference/cohere-transcribe-2.0-coreml
- **FluidAudio** (built into the `fluid` program the app ships and runs the Cohere models with): Apache License 2.0, FluidInference. https://github.com/FluidInference/FluidAudio
- **speech.cpp** (the `speech` program the app ships and runs these models with): MIT License. https://github.com/nyosegawa/speech.cpp

## Methods

Written from the descriptions and checked against these implementations' output, not copied from them:

- Whisper's log-mel features: OpenAI Whisper (MIT) and Hugging Face Transformers' `WhisperFeatureExtractor` (Apache 2.0), as Pipecat uses them.
- The VAD and turn timing: Pipecat (BSD 2-Clause).
- Loudness: ITU-R BS.1770, with the filter parameters pyloudnorm (MIT) uses.
