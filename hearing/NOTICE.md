# Notices

This crate contains no third-party code or model weights. The models are downloaded or shipped by the app; keep these notices with them.

## Models

- **Silero VAD** (`silero_vad.onnx`): MIT License, Silero Team. https://github.com/snakers4/silero-vad
- **Smart Turn v3.2** (`smart-turn-v3.2-cpu.onnx`): BSD 2-Clause License, Daily. https://github.com/pipecat-ai/smart-turn
- **Whisper** (`ggml-large-v3-turbo*.bin`): MIT License, OpenAI; converted to ggml by the whisper.cpp project (MIT). https://github.com/openai/whisper, https://github.com/ggml-org/whisper.cpp
- **Qwen3-ASR 0.6B and 1.7B** (`Qwen3-ASR-*-Q8_0.gguf`): Apache License 2.0, Qwen (Alibaba). https://huggingface.co/Qwen/Qwen3-ASR-0.6B; GGUF by the speech.cpp project. https://huggingface.co/sakasegawa
- **Nemotron 3.5 ASR Streaming 0.6B, ja-dialogue** (`nemotron-3.5-asr-streaming-0.6B-ja-dialogue-Q8_0.gguf`): NVIDIA's model fine-tuned on Japanese dialogue by DeNA, under the OpenMDW License 1.1; GGUF by the speech.cpp project. https://huggingface.co/sakasegawa
- **speech.cpp** (the `speech` program the app ships and runs these models with): MIT License. https://github.com/nyosegawa/speech.cpp
- **SenseVoice Small** (`model.int8.onnx`, `tokens.txt`): FunAudioLLM / Alibaba, under the FunASR model license (https://github.com/modelscope/FunASR, `MODEL_LICENSE`); ONNX export by the sherpa-onnx project (Apache License 2.0). https://github.com/FunAudioLLM/SenseVoice, https://github.com/k2-fsa/sherpa-onnx

## Methods

Written from the descriptions and checked against these implementations' output, not copied from them:

- Whisper's log-mel features: OpenAI Whisper (MIT) and Hugging Face Transformers' `WhisperFeatureExtractor` (Apache 2.0), as Pipecat uses them.
- Kaldi's fbank: Kaldi and kaldi-native-fbank (Apache 2.0).
- SenseVoice's frame stacking, normalization and decoding: sherpa-onnx (Apache 2.0).
- The VAD and turn timing: Pipecat (BSD 2-Clause).
- Loudness: ITU-R BS.1770, with the filter parameters pyloudnorm (MIT) uses.
