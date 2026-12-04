//! Transcription with speech.cpp's recognition models (Haas, Parakeet), each
//! run by a `speech worker` process (feature `speech-cpp`).
//!
//! The app ships speech.cpp's `speech` program beside itself and passes its
//! path in ([`crate::models::OpenOptions::speech_program`]). The worker loads
//! the model once and is kept for as long as the transcriber is; one that
//! stops is started again for the next phrase.
//!
//! The models also hear the turn while the owner speaks it ([`Live`]): as
//! speech.cpp's own realtime server does, the turn so far is recognized again
//! each time [`LIVE_STEP`] more of it has come, and the words are shown as they
//! are. The models read a few seconds of speech in tens of milliseconds, so this
//! keeps up. The turn's final words still come from its phrases.
//!
//! The vocabulary comes as lines of `word=reading,reading`
//! ([`Transcribe::transcribe`]). A model that takes `keywords` (Haas) is given
//! them as they are, and its decoding favours the words and writes each in its
//! right spelling; one that takes a `prompt` is given the words; others are
//! given nothing.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::Error;
use crate::speech_worker::Worker;
use crate::transcribe::{Live, Transcribe};

/// How much more of a turn must come before it is recognized again while the
/// owner speaks: 0.56 s.
pub const LIVE_STEP: usize = crate::SAMPLE_RATE * 56 / 100;

/// A speech.cpp recognition model, run by a worker.
pub struct SpeechCpp {
    program: PathBuf,
    model: PathBuf,
    worker: Worker,
    language: String,
    /// The vocabulary last given, for the readings while the owner speaks.
    vocabulary: String,
    /// The turn heard so far while the owner speaks, and the words of its last reading.
    turn: Vec<f32>,
    read_up_to: usize,
    words: String,
}

impl SpeechCpp {
    /// Starts `program worker model` and waits until the model is loaded.
    pub fn new(program: &Path, model: &Path, language: &str) -> Result<Self, Error> {
        let worker = Worker::start(program, model).map_err(Error)?;
        if worker.model["task"] != "recognition" {
            return Err(Error(format!(
                "{} is not a speech recognition model",
                model.display()
            )));
        }
        let mut transcriber = Self {
            program: program.into(),
            model: model.into(),
            worker,
            language: String::new(),
            vocabulary: String::new(),
            turn: Vec::new(),
            read_up_to: 0,
            words: String::new(),
        };
        transcriber.set_language(language)?;
        Ok(transcriber)
    }

    /// The request for audio already sent as request `id`.
    fn request(&self, id: &str, vocabulary: &str) -> Value {
        let mut request = json!({
            "type": "transcribe",
            "id": id,
            "sample_rate": crate::SAMPLE_RATE,
        });
        if self.worker.takes("language") {
            request["language"] = self.language.clone().into();
        }
        // The names and terms the audio may hold: as keywords with their readings, or as a prompt of the words.
        if self.worker.takes("keywords") {
            let keywords = keywords(vocabulary);
            if !keywords.is_empty() {
                request["keywords"] = keywords.into();
            }
        } else if self.worker.takes("prompt") {
            let keywords = keywords(vocabulary);
            let words: Vec<&str> = keywords
                .lines()
                .map(|line| line.split('=').next().unwrap_or_default())
                .collect();
            if !words.is_empty() {
                request["prompt"] = format!("{}。", words.join("、")).into();
            }
        }
        request
    }
}

impl Transcribe for SpeechCpp {
    fn transcribe(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error> {
        vocabulary.clone_into(&mut self.vocabulary);
        self.recognize(audio, vocabulary)
    }

    fn set_language(&mut self, language: &str) -> Result<(), Error> {
        let known = self.worker.model["languages"]
            .as_array()
            .is_none_or(|codes| codes.iter().any(|code| code == language));
        if !known {
            return Err(Error(format!(
                "this model does not know the language {language:?}"
            )));
        }
        self.language = language.into();
        Ok(())
    }

    fn language(&self) -> &str {
        &self.language
    }

    fn live(&mut self) -> Option<&mut dyn Live> {
        Some(self)
    }
}

impl Live for SpeechCpp {
    fn hear(&mut self, audio: &[f32]) -> Result<String, Error> {
        self.turn.extend_from_slice(audio);
        if self.turn.len() >= self.read_up_to + LIVE_STEP {
            let turn = std::mem::take(&mut self.turn);
            let vocabulary = std::mem::take(&mut self.vocabulary);
            let heard = self.recognize(&turn, &vocabulary);
            self.vocabulary = vocabulary;
            self.turn = turn;
            self.words = heard?;
            self.read_up_to = self.turn.len();
        }
        Ok(self.words.clone())
    }

    fn end(&mut self) {
        self.turn.clear();
        self.read_up_to = 0;
        self.words.clear();
    }
}

impl SpeechCpp {
    /// The words in `audio`, read whole by the worker.
    fn recognize(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error> {
        if audio.is_empty() {
            return Ok(String::new());
        }
        if !self.worker.alive() {
            self.worker = Worker::start(&self.program, &self.model).map_err(Error)?;
        }
        let id = self.worker.id();
        self.worker.send_audio(&id, audio).map_err(Error)?;
        let request = self.request(&id, vocabulary);
        self.worker.send(&request).map_err(Error)?;
        let answer = self.worker.answer(&id).map_err(Error)?;
        Ok(answer.end["text"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_string())
    }
}

/// The vocabulary's well-formed lines, `word` or `word=reading,reading`, cut
/// to 1,000 characters at a line's end.
fn keywords(vocabulary: &str) -> String {
    let mut kept = String::new();
    for line in vocabulary.lines().map(str::trim) {
        let mut parts = line.splitn(2, '=');
        let word = parts.next().unwrap_or_default().trim();
        let readings = parts.next();
        let well_formed = !word.is_empty()
            && !word.contains(',')
            && readings.is_none_or(|r| {
                r.split(',')
                    .all(|r| !r.trim().is_empty() && !r.contains('='))
            });
        if !well_formed {
            continue;
        }
        if kept.chars().count() + line.chars().count() + 1 > 1_000 {
            break;
        }
        if !kept.is_empty() {
            kept.push('\n');
        }
        kept.push_str(line);
    }
    kept
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    /// A worker that answers like speech.cpp's, written as a shell script: it
    /// says it is ready, then answers each `transcribe` line with the number
    /// of chunk lines and the request it was sent.
    fn fake_worker(name: &str, model: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("hearing-speech-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let program = dir.join("speech");
        let script = format!(
            r#"#!/bin/sh
echo "loading" >&2
printf '%s\n' '{{"type":"ready","protocol":4,"version":"test","defaults":{{}},"model":{model}}}'
chunks=0
while IFS= read -r line; do
  case "$line" in
    *'"type":"chunk"'*) chunks=$((chunks + 1)) ;;
    *'"type":"transcribe"'*)
      id=$(printf '%s' "$line" | sed 's/.*"id":"\([^"]*\)".*/\1/')
      language=$(printf '%s' "$line" | sed -n 's/.*"language":"\([^"]*\)".*/\1/p')
      prompt=$(printf '%s' "$line" | sed -n 's/.*"prompt":"\([^"]*\)".*/\1/p')
      keywords=$(printf '%s' "$line" | sed -n 's/.*"keywords":"\([^"]*\)".*/\1/p')
      printf '%s\n' "{{\"type\":\"progress\",\"id\":\"$id\",\"done\":0.5}}"
      printf '%s\n' "{{\"type\":\"end\",\"id\":\"$id\",\"text\":\" $chunks $language $prompt$keywords \",\"stop\":\"complete\"}}"
      chunks=0 ;;
  esac
done
"#
        );
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        program
    }

    /// A model that takes a prompt (none on the menu does yet).
    const PROMPTED: &str = r#"{"task":"recognition","sample_rate":16000,"languages":["en","ja"],"options":[{"name":"language"},{"name":"prompt"}]}"#;
    /// A model that takes keywords, as Haas describes itself.
    const HAAS: &str = r#"{"task":"recognition","languages":["ja"],"options":[{"name":"language"},{"name":"keywords"},{"name":"keywords_alpha"}]}"#;
    /// A model that takes neither, as Parakeet v3 describes itself.
    const PARAKEET: &str = r#"{"task":"recognition","languages":["en","de"],"options":[{"name":"language"},{"name":"timestamps"}]}"#;

    #[test]
    fn sends_the_audio_in_chunks_and_reads_the_text() {
        let program = fake_worker("prompted", PROMPTED);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        // Five seconds at 16 kHz is two chunk lines; a prompt model is given the words.
        let text = asr
            .transcribe(&vec![0.1; 80_000], "Jarvis=ジャービス\n風土記")
            .unwrap();
        assert_eq!(text, "2 ja Jarvis、風土記。");
        asr.set_language("en").unwrap();
        assert_eq!(asr.transcribe(&[0.0; 10], "").unwrap(), "1 en");
        assert!(asr.set_language("fr").is_err());
        assert_eq!(asr.language(), "en");
    }

    #[test]
    fn haas_is_given_the_vocabulary_as_keywords() {
        let program = fake_worker("haas", HAAS);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        let vocabulary = "風土記=ふどき,不動機\nbad=\nJarvis";
        assert_eq!(
            asr.transcribe(&[0.0; 10], vocabulary).unwrap(),
            "1 ja 風土記=ふどき,不動機\nJarvis"
        );
        // While the owner speaks, the turn is read with the same keywords.
        let live = asr.live().unwrap();
        assert_eq!(
            live.hear(&vec![0.1; LIVE_STEP]).unwrap(),
            "1 ja 風土記=ふどき,不動機\nJarvis"
        );
    }

    #[test]
    fn a_model_without_a_vocabulary_is_not_sent_one() {
        let program = fake_worker("parakeet", PARAKEET);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "en").unwrap();
        assert_eq!(asr.transcribe(&[0.0; 10], "Jarvis").unwrap(), "1 en");
        assert!(SpeechCpp::new(&program, Path::new("model.gguf"), "ja").is_err());
    }

    #[test]
    fn reads_the_turn_again_as_it_grows() {
        let program = fake_worker("live", PARAKEET);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "en").unwrap();
        let live = asr.live().expect("hears while the owner talks");
        // Less than a step: nothing read yet.
        assert_eq!(live.hear(&vec![0.1; LIVE_STEP / 2]).unwrap(), "");
        // A step in all: the turn so far (one chunk line) is read.
        assert_eq!(live.hear(&vec![0.1; LIVE_STEP / 2]).unwrap(), "1 en");
        // A little more keeps the last words.
        assert_eq!(live.hear(&[0.1; 100]).unwrap(), "1 en");
        // The next step reads the whole turn again: four seconds more makes it two chunk lines.
        assert_eq!(live.hear(&vec![0.1; 64_000]).unwrap(), "2 en");
        live.end();
        assert_eq!(live.hear(&[0.1; 100]).unwrap(), "");
    }

    #[test]
    fn keeps_only_well_formed_keywords() {
        assert_eq!(keywords("a=b,c\n=x\nd=\ne=f,\ng,h\n i "), "a=b,c\ni");
        let long = "語".repeat(600);
        assert_eq!(keywords(&format!("{long}\n{long}\nok")), long);
    }

    #[test]
    fn a_synthesis_model_is_refused() {
        let program = fake_worker("tts", r#"{"task":"synthesis","options":[]}"#);
        assert!(SpeechCpp::new(&program, Path::new("model.gguf"), "ja").is_err());
    }

    #[test]
    fn a_worker_that_cannot_start_says_why() {
        let dir = std::env::temp_dir().join(format!("hearing-speech-fatal-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let program = dir.join("speech");
        fs::write(
            &program,
            "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"fatal\",\"error\":{\"code\":\"model_file\",\"option\":null,\"message\":\"no such file\"}}'\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        let error = SpeechCpp::new(&program, Path::new("missing.gguf"), "ja")
            .err()
            .unwrap();
        assert_eq!(error.0, "speech.cpp: model_file: no such file");

        let missing = SpeechCpp::new(&dir.join("nothing"), Path::new("m.gguf"), "ja");
        assert!(missing.err().unwrap().0.starts_with("cannot run"));
    }
}
