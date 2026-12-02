"""Writes the fixture and the numbers tests/reference.rs checks the Rust code against.

The reference implementations are the ones the Python voice prototype runs:
Pipecat's Whisper features for Smart Turn (``_whisper_features.py``), the
Silero VAD wrapper's windowing, pyloudnorm's loudness, and ONNX Runtime with the
same two models; for SenseVoice, kaldi-native-fbank's features and sherpa-onnx's
transcripts. Run it with those installed and the models at hand:

    python make_reference.py <pipecat package dir> <dir with silero_vad.onnx and smart-turn-v3.2-cpu.onnx> [<SenseVoice dir>]

The SenseVoice dir is the unpacked sherpa-onnx release (model.int8.onnx,
tokens.txt, test_wavs/). It needs numpy, scipy, pyloudnorm, onnxruntime,
kaldi-native-fbank and sherpa-onnx. The output is committed, so the Rust tests
need none of this.
"""

import importlib.util
import json
import math
import sys
from pathlib import Path

import kaldi_native_fbank as knf
import numpy as np
import onnxruntime as ort
import pyloudnorm

HERE = Path(__file__).parent
RATE = 16000


def fixture() -> np.ndarray:
    """3 s: faint noise, 1.5 s of a voiced, syllable-like buzz, faint noise."""
    state = 12345

    def noise() -> float:
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return ((state >> 8) / 2**24) * 2 - 1

    out = []
    phase = 0.0
    for i in range(3 * RATE):
        t = i / RATE
        x = 0.001 * noise()
        if 0.5 <= t < 2.0:
            f0 = 140 - 30 * (t - 0.5) / 1.5
            phase += 2 * math.pi * f0 / RATE
            voiced = sum(math.sin(k * phase) / k for k in range(1, 21))
            envelope = 0.5 - 0.5 * math.cos(2 * math.pi * 4 * (t - 0.5))
            x += 0.15 * envelope * voiced + 0.01 * noise()
        out.append(x)
    return np.round(np.clip(np.array(out), -1, 1) * 32767).astype(np.int16)


def fbank(audio: np.ndarray) -> np.ndarray:
    """kaldi-native-fbank with the options sherpa-onnx uses for SenseVoice."""
    opts = knf.FbankOptions()
    opts.frame_opts.dither = 0
    opts.frame_opts.snip_edges = True
    opts.frame_opts.window_type = "hamming"
    opts.frame_opts.samp_freq = RATE
    opts.mel_opts.num_bins = 80
    opts.mel_opts.low_freq = 20
    opts.mel_opts.high_freq = 0
    f = knf.OnlineFbank(opts)
    f.accept_waveform(RATE, (audio * 32768).tolist())
    f.input_finished()
    return np.array([f.get_frame(i) for i in range(f.num_frames_ready)], dtype=np.float32)


def sense_voice(folder: Path) -> dict:
    import sherpa_onnx
    import wave

    out = {}
    for language in ("ja", "en"):
        recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(folder / "model.int8.onnx"),
            tokens=str(folder / "tokens.txt"),
            language=language,
            use_itn=False,
            num_threads=1,
        )
        with wave.open(str(folder / "test_wavs" / f"{language}.wav")) as w:
            assert w.getframerate() == RATE and w.getnchannels() == 1
            samples = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, samples)
        recognizer.decode_stream(stream)
        out[language] = stream.result.text
    return out


def main(pipecat: Path, models: Path, sense_voice_dir: Path | None) -> None:
    spec = importlib.util.spec_from_file_location(
        "whisper_features", pipecat / "audio/turn/smart_turn/_whisper_features.py"
    )
    features = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(features)

    pcm = fixture()
    (HERE / "fixture.s16le").write_bytes(pcm.tobytes())
    audio = pcm.astype(np.float32) / 32768.0

    # Smart Turn's input: the last 8 s, padded with silence at the front.
    padded = np.concatenate([np.zeros(8 * RATE - len(audio), dtype=np.float32), audio])
    mel = features.compute_whisper_log_mel_features(padded, do_normalize=True)
    plain = features.compute_whisper_log_mel_features(audio, do_normalize=False)

    meter = pyloudnorm.Meter(RATE)
    levels = {}
    for end in (6400, 12800, 20000, 30000, 40960, 48000):
        lufs = meter.integrated_loudness(audio[end - 6400 : end].astype(np.float64))
        levels[end] = 0.0 if not math.isfinite(lufs) else min(1.0, max(0.0, (lufs + 110) / 100))

    options = ort.SessionOptions()
    options.inter_op_num_threads = 1
    options.intra_op_num_threads = 1
    silero = ort.InferenceSession(str(models / "silero_vad.onnx"), options, providers=["CPUExecutionProvider"])
    state = np.zeros((2, 1, 128), dtype=np.float32)
    context = np.zeros((1, 64), dtype=np.float32)
    vad = []
    for i in range(len(audio) // 512):
        x = np.concatenate([context, audio[i * 512 : (i + 1) * 512][None, :]], axis=1)
        out, state = silero.run(None, {"input": x, "state": state, "sr": np.array(RATE, dtype=np.int64)})
        context = x[:, -64:]
        vad.append(float(out[0][0]))

    turn = ort.InferenceSession(str(models / "smart-turn-v3.2-cpu.onnx"), options, providers=["CPUExecutionProvider"])
    plain_options = ort.SessionOptions()
    plain_options.intra_op_num_threads = 1
    plain_options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    turn_plain = ort.InferenceSession(
        str(models / "smart-turn-v3.2-cpu.onnx"), plain_options, providers=["CPUExecutionProvider"]
    )
    # How hearing runs it on x86 without VNNI (see int8_kernels_saturate in onnx.rs).
    unfused_options = ort.SessionOptions()
    unfused_options.intra_op_num_threads = 1
    unfused_options.add_session_config_entry("session.disable_quant_qdq", "1")
    turn_unfused = ort.InferenceSession(
        str(models / "smart-turn-v3.2-cpu.onnx"), unfused_options, providers=["CPUExecutionProvider"]
    )
    rng = np.random.default_rng(1)

    def smart_turn(clip: np.ndarray) -> dict:
        """Smart Turn's answer for a clip, and how far it moves when the features
        move by 1e-5 (relative) or the int8 layers run unfused (with and
        without the rest of ONNX Runtime's graph optimizations).

        The model is int8, and on a buzz like the fixture's its answer can move a
        lot for tiny changes in its input: rounding into int8 lands on the other
        side of a step. ONNX Runtime's int8 kernels also differ by CPU (with and
        without VNNI); hearing runs them unfused where they would saturate. The
        range shows how much of that to expect, so the Rust test can check
        against it instead of one machine's number.
        """
        clip = np.concatenate([np.zeros(8 * RATE - len(clip), dtype=np.float32), clip])
        x = features.compute_whisper_log_mel_features(clip, do_normalize=True)[None]
        p = float(turn.run(None, {"input_features": x})[0][0][0])
        seen = [p]
        for session in (turn, turn_plain, turn_unfused):
            seen.append(float(session.run(None, {"input_features": x})[0][0][0]))
            for _ in range(6):
                jittered = (x * (1 + 1e-5 * rng.standard_normal(x.shape))).astype(np.float32)
                seen.append(float(session.run(None, {"input_features": jittered})[0][0][0]))
        return {"p": p, "low": min(seen), "high": max(seen)}

    fb = fbank(audio)
    picks = list(range(0, mel.size, 997))
    expected = {
        "mel": {
            "frames": mel.shape[1],
            "sum": float(mel.astype(np.float64).sum()),
            "picks": picks,
            "values": [float(mel.flat[i]) for i in picks],
        },
        "mel_plain": {
            "frames": plain.shape[1],
            "sum": float(plain.astype(np.float64).sum()),
            "values": [float(plain.flat[i]) for i in range(0, plain.size, 499)],
        },
        "fbank": {
            "frames": fb.shape[0],
            "sum": float(fb.astype(np.float64).sum()),
            "values": [float(fb.flat[i]) for i in range(0, fb.size, 499)],
        },
        "levels": {str(k): v for k, v in levels.items()},
        "silero": vad,
        # Clips where the answer is clear: the first 0.75 s (the buzz has just
        # stopped for a breath) and the first 2.5 s (well after the buzz). Clips
        # nearer 0.5 move across the threshold for tiny input changes.
        "smart_turn": {
            "750ms": smart_turn(audio[: 3 * RATE // 4]),
            "2500ms": smart_turn(audio[: 5 * RATE // 2]),
        },
    }
    if sense_voice_dir is not None:
        expected["sense_voice"] = sense_voice(sense_voice_dir)
    (HERE / "expected.json").write_text(json.dumps(expected, indent=1) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]) if len(sys.argv) > 3 else None)
