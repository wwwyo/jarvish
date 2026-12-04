//! Transcription with speech.cpp's recognition models (Qwen3-ASR, Nemotron
//! 3.5 ASR Streaming), each run by a `speech worker` process (feature
//! `speech-cpp`).
//!
//! The app ships speech.cpp's `speech` program beside itself and passes its
//! path in ([`crate::models::OpenOptions::speech_program`]). The worker loads
//! the model once and is kept for as long as the transcriber is; one that
//! stops is started again for the next phrase.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::Error;
use crate::speech_worker::Worker;
use crate::transcribe::Transcribe;

/// A speech.cpp recognition model, run by a worker.
pub struct SpeechCpp {
    program: PathBuf,
    model: PathBuf,
    worker: Worker,
    language: String,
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
        // Qwen3-ASR is told the names and terms the audio may hold.
        let vocabulary = vocabulary.trim();
        if self.worker.takes("prompt") && !vocabulary.is_empty() {
            request["prompt"] = vocabulary.chars().take(1_000).collect::<String>().into();
        }
        request
    }
}

impl Transcribe for SpeechCpp {
    fn transcribe(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error> {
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
      printf '%s\n' "{{\"type\":\"progress\",\"id\":\"$id\",\"done\":0.5}}"
      printf '%s\n' "{{\"type\":\"end\",\"id\":\"$id\",\"text\":\" $chunks $language $prompt \",\"stop\":\"complete\"}}"
      chunks=0 ;;
  esac
done
"#
        );
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        program
    }

    const QWEN: &str = r#"{"task":"recognition","sample_rate":16000,"languages":["en","ja"],"options":[{"name":"language"},{"name":"prompt"}]}"#;

    #[test]
    fn sends_the_audio_in_chunks_and_reads_the_text() {
        let program = fake_worker("qwen", QWEN);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        // Five seconds at 16 kHz is two chunk lines.
        let text = asr.transcribe(&vec![0.1; 80_000], "Jarvis").unwrap();
        assert_eq!(text, "2 ja Jarvis");
        asr.set_language("en").unwrap();
        assert_eq!(asr.transcribe(&[0.0; 10], "").unwrap(), "1 en");
        assert!(asr.set_language("fr").is_err());
        assert_eq!(asr.language(), "en");
    }

    #[test]
    fn a_model_without_a_prompt_is_not_sent_one() {
        let model = r#"{"task":"recognition","languages":["ja"],"options":[{"name":"language"},{"name":"chunk_size_ms"}]}"#;
        let program = fake_worker("nemotron", model);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        assert_eq!(asr.transcribe(&[0.0; 10], "Jarvis").unwrap(), "1 ja");
        assert!(SpeechCpp::new(&program, Path::new("model.gguf"), "en").is_err());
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
