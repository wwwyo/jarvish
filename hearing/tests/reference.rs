//! The Rust code against the Python reference (see `reference/make_reference.py`).
//!
//! The features and the loudness always run. The models run when
//! `HEARING_ONNXRUNTIME` names the ONNX Runtime library and `HEARING_MODELS`
//! the folder with `silero_vad.onnx` and `smart-turn-v3.2-cpu.onnx`
//! (`scripts/fetch-test-assets.sh` gets both); without them those tests say so
//! and pass. SenseVoice runs when `HEARING_SENSE_VOICE` names the unpacked
//! sherpa-onnx release folder (about 1 GB to download, so CI leaves it out).

use hearing::SAMPLE_RATE;
use hearing::mel::{MelSpectrogram, N_MELS};
use serde_json::Value;

fn fixture() -> Vec<f32> {
    include_bytes!("reference/fixture.s16le")
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&b| f32::from(i16::from_le_bytes(b)) / 32768.0)
        .collect()
}

fn expected() -> Value {
    serde_json::from_str(include_str!("reference/expected.json")).unwrap()
}

fn floats(v: &Value) -> Vec<f64> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_f64().unwrap())
        .collect()
}

fn padded_to_8s(audio: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0; 8 * SAMPLE_RATE - audio.len()];
    out.extend_from_slice(audio);
    out
}

#[test]
fn smart_turn_features_match_python() {
    let want = &expected()["mel"];
    let mel = MelSpectrogram::new().compute(&padded_to_8s(&fixture()), true);
    assert_eq!(mel.frames as u64, want["frames"].as_u64().unwrap());
    assert_eq!(mel.data.len(), N_MELS * mel.frames);
    let picks = want["picks"].as_array().unwrap();
    for (pick, value) in picks.iter().zip(floats(&want["values"])) {
        let got = f64::from(mel.data[pick.as_u64().unwrap() as usize]);
        assert!(
            (got - value).abs() < 1e-4,
            "feature {pick}: {got} vs {value}"
        );
    }
    let sum: f64 = mel.data.iter().map(|&v| f64::from(v)).sum();
    let want_sum = want["sum"].as_f64().unwrap();
    assert!(
        (sum - want_sum).abs() / want_sum.abs() < 1e-5,
        "sum {sum} vs {want_sum}"
    );
}

#[test]
fn plain_features_match_python() {
    let want = &expected()["mel_plain"];
    // The Python helper pads at the end to 8 s.
    let mut audio = fixture();
    audio.resize(8 * SAMPLE_RATE, 0.0);
    let mel = MelSpectrogram::new().compute(&audio, false);
    assert_eq!(mel.frames as u64, want["frames"].as_u64().unwrap());
    for (i, value) in floats(&want["values"]).into_iter().enumerate() {
        let got = f64::from(mel.data[i * 499]);
        assert!(
            (got - value).abs() < 1e-4,
            "feature {}: {got} vs {value}",
            i * 499
        );
    }
}

#[test]
fn fbank_matches_kaldi_native_fbank() {
    let want = &expected()["fbank"];
    let out = hearing::fbank::Fbank::new().compute(&fixture());
    assert_eq!(
        (out.len() / hearing::fbank::N_MELS) as u64,
        want["frames"].as_u64().unwrap()
    );
    for (i, value) in floats(&want["values"]).into_iter().enumerate() {
        let got = f64::from(out[i * 499]);
        assert!(
            (got - value).abs() < 1e-3,
            "feature {}: {got} vs {value}",
            i * 499
        );
    }
    let sum: f64 = out.iter().map(|&v| f64::from(v)).sum();
    let want_sum = want["sum"].as_f64().unwrap();
    assert!(
        (sum - want_sum).abs() / want_sum.abs() < 1e-5,
        "sum {sum} vs {want_sum}"
    );
}

#[test]
fn loudness_matches_pyloudnorm() {
    let audio = fixture();
    for (end, value) in expected()["levels"].as_object().unwrap() {
        let end: usize = end.parse().unwrap();
        let got = f64::from(hearing::volume::level(&audio[end - 6400..end]));
        let want = value.as_f64().unwrap();
        assert!((got - want).abs() < 1e-4, "level at {end}: {got} vs {want}");
    }
}

#[cfg(feature = "onnx")]
mod models {
    use super::*;
    use hearing::onnx::{Provider, SileroVad, SmartTurn, load_runtime};
    use hearing::{SpeechModel, TurnModel};
    use std::path::PathBuf;

    fn models() -> Option<PathBuf> {
        let (Ok(lib), Ok(dir)) = (
            std::env::var("HEARING_ONNXRUNTIME"),
            std::env::var("HEARING_MODELS"),
        ) else {
            eprintln!("skipped: set HEARING_ONNXRUNTIME and HEARING_MODELS to run the models");
            return None;
        };
        load_runtime(lib).unwrap();
        Some(PathBuf::from(dir))
    }

    #[test]
    fn silero_matches_onnxruntime_in_python() {
        let Some(dir) = models() else { return };
        let mut vad = SileroVad::new(dir.join("silero_vad.onnx"), Provider::Cpu).unwrap();
        let want = floats(&expected()["silero"]);
        let audio = fixture();
        for (i, (window, want)) in audio.as_chunks::<512>().0.iter().zip(want).enumerate() {
            let got = f64::from(vad.probability(window).unwrap());
            assert!((got - want).abs() < 1e-4, "window {i}: {got} vs {want}");
        }
        // After a reset it starts over the same way.
        vad.reset();
        let first = f64::from(vad.probability(&audio[..512]).unwrap());
        assert!((first - floats(&expected()["silero"])[0]).abs() < 1e-4);
    }

    #[test]
    fn smart_turn_matches_onnxruntime_in_python() {
        let Some(dir) = models() else { return };
        let mut turn = SmartTurn::new(dir.join("smart-turn-v3.2-cpu.onnx"), Provider::Cpu).unwrap();
        let want = &expected()["smart_turn"];
        let audio = fixture();
        // The model is int8: on the fixture's buzz a change of 1e-5 in its
        // input, or another CPU's int8 kernels, can move its answer by a lot
        // (`make_reference.py` measures how much, as `low` to `high`). So the
        // features going in are checked exactly in
        // `smart_turn_features_match_python`, and here the answer must reach the
        // same decision as Python's and stay within the range Python's own
        // answers spread over, with a little room on the logit scale.
        let logit = |p: f64| (p / (1.0 - p)).ln();
        for (name, samples) in [
            ("750ms", 3 * SAMPLE_RATE / 4),
            ("2500ms", 5 * SAMPLE_RATE / 2),
        ] {
            let got = f64::from(turn.probability(&audio[..samples]).unwrap());
            let at = |key: &str| want[name][key].as_f64().unwrap();
            assert_eq!(got > 0.5, at("p") > 0.5, "{name}: {got} vs {}", at("p"));
            assert!(
                logit(got) > logit(at("low")) - 0.5 && logit(got) < logit(at("high")) + 0.5,
                "{name}: {got} outside {}..{}",
                at("low"),
                at("high")
            );
        }
    }

    /// 16-bit mono PCM from a WAV file's `data` chunk.
    fn wav(path: &std::path::Path) -> Vec<f32> {
        let bytes = std::fs::read(path).unwrap();
        let mut at = 12;
        while at + 8 <= bytes.len() {
            let id = &bytes[at..at + 4];
            let len = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
            if id == b"data" {
                return bytes[at + 8..at + 8 + len]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|&b| f32::from(i16::from_le_bytes(b)) / 32768.0)
                    .collect();
            }
            at += 8 + len + (len & 1);
        }
        panic!("no data in {}", path.display());
    }

    #[test]
    fn sense_voice_matches_sherpa_onnx() {
        use hearing::Transcribe;
        use hearing::sense_voice::SenseVoice;
        let (Some(_), Ok(dir)) = (models(), std::env::var("HEARING_SENSE_VOICE")) else {
            eprintln!("skipped: set HEARING_SENSE_VOICE to run SenseVoice");
            return;
        };
        let dir = PathBuf::from(dir);
        let mut model = SenseVoice::new(
            dir.join("model.int8.onnx"),
            dir.join("tokens.txt"),
            "ja",
            Provider::Cpu,
        )
        .unwrap();
        for (language, want) in expected()["sense_voice"].as_object().unwrap() {
            model.set_language(language).unwrap();
            let audio = wav(&dir.join("test_wavs").join(format!("{language}.wav")));
            let got = model.transcribe(&audio, "").unwrap();
            assert_eq!(got, want.as_str().unwrap(), "{language}");
        }
    }
}
