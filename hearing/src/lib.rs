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

pub const DEFAULT_LANGUAGE: &str = "en";

pub const SAMPLE_RATE: usize = 16_000;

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
