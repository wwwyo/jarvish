pub mod say;
pub mod speech_cpp;
mod speech_worker;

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Voice {
    pub id: String,
    pub name: String,
    pub language: String,
}

pub trait Speak: Send {
    fn voices(&mut self) -> Result<Vec<Voice>, Error>;

    fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error>;

    fn prepare(&mut self, _voice: &str) -> Result<(), Error> {
        Ok(())
    }

    fn set_speed(&mut self, _speed: f32) {}

    fn alive(&mut self) -> bool {
        true
    }
}

pub const SPEED_RANGE: (f32, f32) = (0.5, 2.0);

pub fn clamp_speed(speed: f32) -> f32 {
    if speed.is_finite() {
        speed.clamp(SPEED_RANGE.0, SPEED_RANGE.1)
    } else {
        1.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Languages {
    Many,
    Only(&'static [&'static str]),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EngineInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub languages: Languages,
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

    pub fn may_be_unready(&self) -> bool {
        speech_cpp::model(self.id).is_some()
    }

    pub fn open(&self) -> Result<Box<dyn Speak>, Error> {
        match speech_cpp::model(self.id) {
            Some(model) => {
                let places = speech_cpp::places()?;
                Ok(Box::new(speech_cpp::SpeechCpp::open(model, &places)?))
            }
            None => Ok(Box::new(say::Say::default())),
        }
    }
}

pub const DEFAULT_ENGINE: &str = "say";

pub const ENGINES: &[EngineInfo] = &[
    EngineInfo {
        id: "say",
        name: "macOS",
        languages: Languages::Many,
    },
    EngineInfo {
        id: "qwen3-tts",
        name: "Qwen3-TTS",
        languages: Languages::Only(speech_cpp::QWEN3_TTS_LANGUAGES),
    },
    EngineInfo {
        id: "irodori-tts",
        name: "Irodori-TTS",
        languages: Languages::Only(&["ja"]),
    },
];

pub fn engine_for(chosen: &str, language: &str) -> &'static EngineInfo {
    EngineInfo::get(chosen)
        .filter(|e| e.supports(language))
        .unwrap_or(&ENGINES[0])
}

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
        assert_eq!(engine_for("irodori-tts", "ja").id, "irodori-tts");
        assert_eq!(engine_for("irodori-tts", "en").id, "say");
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
