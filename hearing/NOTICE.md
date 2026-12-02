# Notices

This crate contains no third-party code or model weights. The models are downloaded or shipped by the app; keep these notices with them.

## Models

- **Silero VAD** (`silero_vad.onnx`): MIT License, Silero Team. https://github.com/snakers4/silero-vad
- **Smart Turn v3.2** (`smart-turn-v3.2-cpu.onnx`): BSD 2-Clause License, Daily. https://github.com/pipecat-ai/smart-turn
- **Whisper** (`ggml-large-v3-turbo*.bin`): MIT License, OpenAI; converted to ggml by the whisper.cpp project (MIT). https://github.com/openai/whisper, https://github.com/ggml-org/whisper.cpp
- **SenseVoice Small** (`model.int8.onnx`, `tokens.txt`): FunAudioLLM / Alibaba, under the FunASR model license (https://github.com/modelscope/FunASR, `MODEL_LICENSE`); ONNX export by the sherpa-onnx project (Apache License 2.0). https://github.com/FunAudioLLM/SenseVoice, https://github.com/k2-fsa/sherpa-onnx

## Methods

Written from the descriptions and checked against these implementations' output, not copied from them:

- Whisper's log-mel features: OpenAI Whisper (MIT) and Hugging Face Transformers' `WhisperFeatureExtractor` (Apache 2.0), as Pipecat uses them.
- Kaldi's fbank: Kaldi and kaldi-native-fbank (Apache 2.0).
- SenseVoice's frame stacking, normalization and decoding: sherpa-onnx (Apache 2.0).
- The VAD and turn timing: Pipecat (BSD 2-Clause).
- Loudness: ITU-R BS.1770, with the filter parameters pyloudnorm (MIT) uses.
