//! Hearing for a voice assistant: when the owner starts talking, when they
//! have finished, whether talking over the assistant means "stop", and what
//! they said.
//!
//! ```text
//! microphone (16 kHz) ─▶ VAD (Silero) ─▶ turn model (Smart Turn v3.2) ─▶ Event::TurnEnded
//!                              │
//!                              ├─ each pause: Event::Phrase ─▶ Transcribe
//!                              └─ while the assistant talks: barge-in judge ─▶ Event::Interrupt / Backchannel
//! ```
//!
//! The parts are traits ([`vad::SpeechModel`], [`turn::TurnModel`],
//! [`barge_in::BargeIn`]), so the logic is tested without models. With the
//! `onnx` feature, [`onnx`] runs Silero VAD and Smart Turn on ONNX Runtime; with
//! `apple-speech` on a Mac,
//! [`speech_analyzer`] transcribes with Apple's SpeechAnalyzer (macOS 26), and
//! shows the words while the owner talks; with `speech-cpp`, `speech_cpp`
//! transcribes with speech.cpp's Haas or Parakeet in a `speech worker`
//! process, also while the owner talks. [`models`] lists the transcription models,
//! downloads them and opens the chosen one. The language is always
//! given from outside, never detected from speech ([`DEFAULT_LANGUAGE`] when
//! none is given). The crate depends
//! on nothing else in its repository.

pub mod barge_in;
pub mod listener;
pub mod mel;
pub mod models;
pub mod speech_analyzer;
pub mod transcribe;
pub mod turn;
pub mod vad;
pub mod volume;

#[cfg(feature = "onnx")]
pub mod onnx;
#[cfg(feature = "speech-cpp")]
pub mod speech_cpp;
#[cfg(feature = "speech-cpp")]
mod speech_worker;

pub use barge_in::{BargeIn, ByLength, ByWords, Verdict, WordRules};
pub use listener::{Event, Listener};
pub use models::{CATALOG, Fetch, ModelInfo, ModelStatus, ModelStore, Progress, default_model};
pub use transcribe::{Live, Transcribe};
pub use turn::{TurnDetector, TurnEnd, TurnModel, TurnParams, TurnStep};
pub use vad::{SpeechModel, Vad, VadParams, VadState};

/// The language when the owner has not chosen one, as an ISO 639-1 code.
/// The owner chooses it; nothing here detects it. Transcription, the barge-in
/// words and the voice that reads aloud all follow the same choice.
pub const DEFAULT_LANGUAGE: &str = "en";

/// The only sample rate: 16 kHz mono.
pub const SAMPLE_RATE: usize = 16_000;

/// Something a model or the runtime refused.
#[derive(Debug)]
pub struct Error(pub String);

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}
