//! Style-Bert-VITS2 voices read in the app, with no other app on the Mac: Japanese, from voices the owner downloads
//! in the settings window ([`store`]).
//!
//! A sentence is read in three steps: jpreprocess finds its words' readings and accents ([`text`]), BERT gives each
//! character features of its meaning, and the voice turns the phonemes, their pitches and those features into
//! sound. BERT and the voice run on ONNX Runtime, the library the hearing crate loads; the app hands its
//! environment over ([`Sbv2::new`]). The downloads work without the `sbv2` feature; reading needs it.

pub mod store;

#[cfg(feature = "sbv2")]
mod model;
#[cfg(feature = "sbv2")]
pub mod text;

use crate::Voice;

pub use store::{Fetch, Progress, VOICES, VoiceInfo, VoiceStatus, VoiceStore};

/// The language every voice here speaks.
pub const LANGUAGE: &str = "ja";

/// The downloaded voices, as the engine lists them.
pub fn voices(store: &VoiceStore) -> Vec<Voice> {
    store
        .list()
        .into_iter()
        .filter(|v| v.installed)
        .map(|v| Voice {
            id: v.info.id.into(),
            name: v.info.name.into(),
            language: LANGUAGE.into(),
        })
        .collect()
}

#[cfg(feature = "sbv2")]
pub use engine::Sbv2;

#[cfg(feature = "sbv2")]
mod engine {
    use ort::environment::Environment;

    use super::model::{Bert, Reading, Voice as Model, over_phonemes, wav};
    use super::store::{BERT, DICTIONARY, VOCABULARY, VoiceStore};
    use super::text::Frontend;
    use crate::{Error, Speak, Voice, clamp_speed};

    /// The engine: the store's voices, loaded when first used and kept.
    pub struct Sbv2 {
        store: VoiceStore,
        environment: Environment,
        reader: Option<(Frontend, Bert)>,
        /// The voice last used, by id.
        voice: Option<(String, Model)>,
        speed: f32,
    }

    impl Sbv2 {
        pub fn new(store: VoiceStore, environment: Environment) -> Self {
            Self {
                store,
                environment,
                reader: None,
                voice: None,
                speed: 1.0,
            }
        }

        fn load(&mut self, voice: &str) -> Result<(), Error> {
            if !self.store.kit_installed() {
                return Err(Error::new("download a Style-Bert-VITS2 voice first"));
            }
            if self.reader.is_none() {
                let frontend = Frontend::new(&self.store.kit_file(DICTIONARY))?;
                let bert = Bert::new(
                    &self.environment,
                    &self.store.kit_file(BERT),
                    &self.store.kit_file(VOCABULARY),
                )?;
                self.reader = Some((frontend, bert));
            }
            if self.voice.as_ref().is_none_or(|(id, _)| id != voice) {
                let file = self
                    .store
                    .voice_file(voice)
                    .ok_or_else(|| Error(format!("the voice {voice:?} is not downloaded")))?;
                // The voice before is let go first: only one is kept.
                self.voice = None;
                self.voice = Some((voice.into(), Model::new(&self.environment, &file)?));
            }
            Ok(())
        }
    }

    impl Speak for Sbv2 {
        fn voices(&mut self) -> Result<Vec<Voice>, Error> {
            Ok(super::voices(&self.store))
        }

        fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error> {
            self.load(voice)?;
            let (Some((frontend, bert)), Some((_, model))) = (&mut self.reader, &mut self.voice)
            else {
                return Err(Error::new("the voice did not load"));
            };
            let reading = frontend.read(text)?;
            let input = reading.input();
            let (hidden, features) = bert.features(&reading.text)?;
            if features.len() / hidden != input.per_token.len() {
                return Err(Error::new("BERT's tokens do not match the text"));
            }
            let bert = over_phonemes(hidden, &features, &input.per_token);
            let audio = model.speak(
                &input,
                bert,
                Reading {
                    length: 1.0 / self.speed,
                    ..Reading::default()
                },
            )?;
            Ok(wav(&audio, model.sample_rate))
        }

        fn prepare(&mut self, voice: &str) -> Result<(), Error> {
            self.load(voice)
        }

        fn set_speed(&mut self, speed: f32) {
            self.speed = clamp_speed(speed);
        }
    }
}

/// The engine end to end, on stand-in models with the real ones' inputs and outputs (`tests/stand-ins`), when a test
/// has ONNX Runtime (`SBV2_ONNXRUNTIME`) and jpreprocess's dictionary (`SBV2_DICTIONARY`):
/// `scripts/fetch-test-assets.sh` fetches both.
#[cfg(all(test, feature = "sbv2"))]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use super::store::{BERT, DICTIONARY, VOCABULARY};
    use super::*;
    use crate::Speak;

    fn copy_dir(from: &Path, to: &Path) {
        fs::create_dir_all(to).unwrap();
        for entry in fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }

    #[test]
    fn a_sentence_is_read_through_both_models() {
        let (Some(runtime), Some(dictionary)) = (
            std::env::var_os("SBV2_ONNXRUNTIME"),
            std::env::var_os("SBV2_DICTIONARY"),
        ) else {
            eprintln!(
                "skipped: set SBV2_ONNXRUNTIME and SBV2_DICTIONARY (scripts/fetch-test-assets.sh)"
            );
            return;
        };
        let stand_ins = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/stand-ins");
        let dir = std::env::temp_dir().join(format!("speaking-sbv2-engine-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = VoiceStore::new(&dir);
        fs::create_dir_all(store.kit_dir()).unwrap();
        fs::copy(stand_ins.join("bert.onnx"), store.kit_file(BERT)).unwrap();
        fs::write(
            store.kit_file(VOCABULARY),
            "[PAD]\n[CLS]\n[SEP]\n[UNK]\nこ\nん\nに\nち\nは\n.\n",
        )
        .unwrap();
        copy_dir(Path::new(&dictionary), &store.kit_file(DICTIONARY));
        assert!(voices(&store).is_empty());
        fs::copy(stand_ins.join("voice.aivmx"), dir.join(VOICES[0].file)).unwrap();
        assert_eq!(voices(&store)[0].id, VOICES[0].id);

        let environment = ort::init_from(PathBuf::from(runtime))
            .unwrap()
            .with_name("speaking-test")
            .build()
            .unwrap();
        let mut engine = Sbv2::new(store, environment);
        engine.prepare(VOICES[0].id).unwrap();
        let wav = engine.synthesize("こんにちは。", VOICES[0].id).unwrap();
        // The stand-in's sound is a sample a model input: 12 phonemes with blanks between and around them.
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 22_050);
        assert_eq!(wav.len(), 44 + 2 * (2 * 12 + 1));
        // The first sample is the blank (0), plus BERT's start token (1) and the plain style (0.25): over 1.
        assert_eq!(i16::from_le_bytes([wav[44], wav[45]]), i16::MAX);
        assert!(engine.synthesize("こんにちは。", "nobody").is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
