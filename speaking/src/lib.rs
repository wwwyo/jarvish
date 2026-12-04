//! Speech for a voice assistant, from whichever engine the owner chose.
//!
//! Every engine turns text into a WAV file in memory ([`Speak::synthesize`]);
//! the app plays it. Playing it in the app's web view, the same place the
//! microphone is opened, lets the browser's echo cancellation hear what is
//! being played (so the assistant does not hear itself) and lets the page
//! draw its volume. Stopping is stopping that playback.
//!
//! The engines ([`ENGINES`]):
//!
//! - `say` (default): macOS's own voices, in many languages. More can be
//!   added in System Settings.
//! - `aivisspeech`: AivisSpeech Engine running on this Mac (Japanese). The
//!   owner can install voice models they downloaded (`.aivmx`) with
//!   [`aivis::AivisModels`].
//! - `voicevox`: VOICEVOX Engine running on this Mac (Japanese).
//! - `qwen3-tts`, `irodori-tts`: speech.cpp's models (Qwen3-TTS in ten
//!   languages, Irodori-TTS in Japanese), run in this app by speech.cpp's
//!   `speech` program once their model is downloaded ([`speech_cpp`]).
//!
//! The language is the owner's choice, the same one transcription uses; an
//! engine that does not speak it is not offered for it ([`EngineInfo::supports`]).

pub mod aivis;
mod http;
pub mod say;
pub mod speech_cpp;
mod speech_worker;
pub mod voicevox;

use std::net::SocketAddr;

/// Something an engine or the system refused.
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

/// One voice an engine has.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Voice {
    /// What to pass to [`Speak::synthesize`]; stable, for settings.
    pub id: String,
    /// For people.
    pub name: String,
    /// The language it speaks, as a code (`en`, `ja`).
    pub language: String,
}

/// A text-to-speech engine.
pub trait Speak: Send {
    /// The voices it has now (models can be added while the app runs).
    fn voices(&mut self) -> Result<Vec<Voice>, Error>;

    /// `text` read aloud by `voice`, as a WAV file.
    fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error>;

    /// Gets `voice` ready before the first sentence, so that sentence is not
    /// kept waiting while the engine loads it. Nothing to do by default.
    fn prepare(&mut self, _voice: &str) -> Result<(), Error> {
        Ok(())
    }

    /// Reads faster or slower from the next sentence on: `speed` is a share of
    /// the voice's own pace (1.5 is half as fast again), kept within
    /// [`SPEED_RANGE`]. The voice's own pace by default.
    fn set_speed(&mut self, _speed: f32) {}
}

/// The slowest and fastest an engine is asked to read.
pub const SPEED_RANGE: (f32, f32) = (0.5, 2.0);

/// `speed` within [`SPEED_RANGE`]; 1 when it is not a number.
pub fn clamp_speed(speed: f32) -> f32 {
    if speed.is_finite() {
        speed.clamp(SPEED_RANGE.0, SPEED_RANGE.1)
    } else {
        1.0
    }
}

/// The languages an engine speaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Languages {
    /// Whichever its voices speak.
    Many,
    Only(&'static [&'static str]),
}

/// One engine on the menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EngineInfo {
    /// Stable, for settings: `say`.
    pub id: &'static str,
    /// For people.
    pub name: &'static str,
    pub languages: Languages,
    /// Where a local engine listens; `None` for `say`.
    pub address: Option<&'static str>,
    /// Whether the owner can add voice models they downloaded.
    pub installs_models: bool,
}

impl EngineInfo {
    pub fn get(id: &str) -> Option<&'static EngineInfo> {
        ENGINES.iter().find(|e| e.id == id)
    }

    pub fn supports(&self, language: &str) -> bool {
        match self.languages {
            Languages::Many => true,
            Languages::Only(codes) => codes.contains(&language),
        }
    }

    /// Whether it may not be ready to speak: a local engine that is not
    /// running, or a speech.cpp model not downloaded yet. The app reads with
    /// `say` meanwhile.
    pub fn may_be_unready(&self) -> bool {
        self.address.is_some() || speech_cpp::model(self.id).is_some()
    }

    /// Opens the engine. A local engine is not contacted until it is used; a
    /// speech.cpp engine must have its model downloaded, and loads it on the
    /// first sentence.
    pub fn open(&self) -> Result<Box<dyn Speak>, Error> {
        if let Some(model) = speech_cpp::model(self.id) {
            let places = speech_cpp::places()?;
            return Ok(Box::new(speech_cpp::SpeechCpp::open(model, &places)?));
        }
        match self.address {
            None => Ok(Box::new(say::Say::default())),
            Some(address) => {
                let address: SocketAddr = address
                    .parse()
                    .map_err(|_| Error(format!("bad address {address}")))?;
                Ok(Box::new(voicevox::VoicevoxEngine::new(self.name, address)?))
            }
        }
    }
}

/// The engine used until the owner picks another.
pub const DEFAULT_ENGINE: &str = "say";

/// Every engine on the menu, the default first.
pub const ENGINES: &[EngineInfo] = &[
    EngineInfo {
        id: "say",
        name: "macOS",
        languages: Languages::Many,
        address: None,
        installs_models: false,
    },
    EngineInfo {
        id: "aivisspeech",
        name: "AivisSpeech",
        languages: Languages::Only(&["ja"]),
        address: Some(aivis::ADDRESS),
        installs_models: true,
    },
    EngineInfo {
        id: "voicevox",
        name: "VOICEVOX",
        languages: Languages::Only(&["ja"]),
        address: Some(voicevox::ADDRESS),
        installs_models: false,
    },
    EngineInfo {
        id: "qwen3-tts",
        name: "Qwen3-TTS",
        languages: Languages::Only(speech_cpp::QWEN3_TTS_LANGUAGES),
        address: None,
        installs_models: false,
    },
    EngineInfo {
        id: "irodori-tts",
        name: "Irodori-TTS",
        languages: Languages::Only(&["ja"]),
        address: None,
        installs_models: false,
    },
];

/// The engine to use for `language`: the chosen one if it speaks it, else the default.
pub fn engine_for(chosen: &str, language: &str) -> &'static EngineInfo {
    EngineInfo::get(chosen)
        .filter(|e| e.supports(language))
        .unwrap_or(&ENGINES[0])
}

/// The voice to use: the chosen one if it is there and speaks `language`,
/// else the first voice that does. Engines list a language's usual voice
/// first (for `say`, Samantha in English and Kyoko in Japanese).
pub fn voice_for<'a>(
    voices: &'a [Voice],
    chosen: Option<&str>,
    language: &str,
) -> Option<&'a Voice> {
    voices
        .iter()
        .find(|v| Some(v.id.as_str()) == chosen && v.language == language)
        .or_else(|| voices.iter().find(|v| v.language == language))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_stays_in_range() {
        assert_eq!(clamp_speed(1.25), 1.25);
        assert_eq!(clamp_speed(9.0), 2.0);
        assert_eq!(clamp_speed(0.0), 0.5);
        assert_eq!(clamp_speed(f32::NAN), 1.0);
    }

    #[test]
    fn say_is_the_default_and_speaks_everything() {
        assert_eq!(ENGINES[0].id, DEFAULT_ENGINE);
        assert!(ENGINES[0].supports("fr"));
    }

    #[test]
    fn a_japanese_engine_falls_back_to_say_in_english() {
        assert_eq!(engine_for("aivisspeech", "ja").id, "aivisspeech");
        assert_eq!(engine_for("aivisspeech", "en").id, "say");
        assert_eq!(engine_for("nope", "ja").id, "say");
    }

    #[test]
    fn speech_cpp_engines_have_a_model_and_wait_for_it() {
        for engine in ENGINES {
            assert_eq!(
                engine.may_be_unready(),
                engine.id != "say",
                "{} may not be ready",
                engine.id
            );
        }
        assert_eq!(speech_cpp::model("qwen3-tts").unwrap().id, "qwen3-tts-0.6b");
        assert!(speech_cpp::model("say").is_none());
        assert_eq!(engine_for("irodori-tts", "en").id, "say");
        assert_eq!(engine_for("qwen3-tts", "en").id, "qwen3-tts");
    }

    #[test]
    fn voices_follow_the_language() {
        let v = |id: &str, language: &str| Voice {
            id: id.into(),
            name: id.into(),
            language: language.into(),
        };
        let voices = [v("Samantha", "en"), v("Kyoko", "ja"), v("Daniel", "en")];
        assert_eq!(
            voice_for(&voices, Some("Daniel"), "en").unwrap().id,
            "Daniel"
        );
        assert_eq!(
            voice_for(&voices, Some("Kyoko"), "en").unwrap().id,
            "Samantha"
        );
        assert_eq!(voice_for(&voices, None, "ja").unwrap().id, "Kyoko");
        assert!(voice_for(&voices, None, "fr").is_none());
    }
}
