use std::ops::Range;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::Error;
use crate::speech_worker::Worker;
use crate::transcribe::{Live, Transcribe};

pub const LIVE_STEP: usize = crate::SAMPLE_RATE * 56 / 100;

pub const PIECE_MAX: usize = crate::SAMPLE_RATE * 25;
const PIECE_MIN: usize = crate::SAMPLE_RATE * 15;
const QUIET: usize = crate::SAMPLE_RATE / 5;
const QUIET_HOP: usize = crate::SAMPLE_RATE / 100;

pub struct SpeechCpp {
    name: &'static str,
    program: PathBuf,
    model: PathBuf,
    worker: Worker,
    language: String,
    vocabulary: String,
    turn: Vec<f32>,
    read_up_to: usize,
    words: String,
    settled: Vec<(Range<usize>, String)>,
}

impl SpeechCpp {
    pub fn new(program: &Path, model: &Path, language: &str) -> Result<Self, Error> {
        Self::named("speech.cpp", program, model, language)
    }

    pub fn named(
        name: &'static str,
        program: &Path,
        model: &Path,
        language: &str,
    ) -> Result<Self, Error> {
        let worker = Worker::start(name, program, model).map_err(Error)?;
        if worker.model["task"] != "recognition" {
            return Err(Error(format!(
                "{} is not a speech recognition model",
                model.display()
            )));
        }
        let mut transcriber = Self {
            name,
            program: program.into(),
            model: model.into(),
            worker,
            language: String::new(),
            vocabulary: String::new(),
            turn: Vec::new(),
            read_up_to: 0,
            words: String::new(),
            settled: Vec::new(),
        };
        transcriber.set_language(language)?;
        Ok(transcriber)
    }

    fn request(&self, id: &str, vocabulary: &str) -> Value {
        let mut request = json!({
            "type": "transcribe",
            "id": id,
            "sample_rate": crate::SAMPLE_RATE,
        });
        if self.worker.takes("language") {
            request["language"] = self.language.clone().into();
        }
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
        self.read(audio, vocabulary, &mut Vec::new())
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

    fn whole_turns(&self) -> bool {
        true
    }
}

impl Live for SpeechCpp {
    fn hear(&mut self, audio: &[f32]) -> Result<String, Error> {
        self.turn.extend_from_slice(audio);
        if self.turn.len() >= self.read_up_to + LIVE_STEP {
            let turn = std::mem::take(&mut self.turn);
            let vocabulary = std::mem::take(&mut self.vocabulary);
            let mut settled = std::mem::take(&mut self.settled);
            let heard = self.read(&turn, &vocabulary, &mut settled);
            self.vocabulary = vocabulary;
            self.turn = turn;
            self.settled = settled;
            self.words = heard?;
            self.read_up_to = self.turn.len();
        }
        Ok(self.words.clone())
    }

    fn end(&mut self) {
        self.turn.clear();
        self.read_up_to = 0;
        self.words.clear();
        self.settled.clear();
    }
}

impl SpeechCpp {
    fn read(
        &mut self,
        audio: &[f32],
        vocabulary: &str,
        settled: &mut Vec<(Range<usize>, String)>,
    ) -> Result<String, Error> {
        let pieces = pieces(audio);
        let last = pieces.len().saturating_sub(1);
        let mut words = Vec::with_capacity(pieces.len());
        for (i, piece) in pieces.into_iter().enumerate() {
            if let Some((_, text)) = settled.iter().find(|(range, _)| *range == piece) {
                words.push(text.clone());
                continue;
            }
            let text = self.recognize(&audio[piece.clone()], vocabulary)?;
            if i < last {
                settled.push((piece, text.clone()));
            }
            words.push(text);
        }
        words.retain(|text| !text.is_empty());
        let between = if unspaced(&self.language) { "" } else { " " };
        Ok(words.join(between))
    }

    fn recognize(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error> {
        if audio.is_empty() {
            return Ok(String::new());
        }
        if !self.worker.alive() {
            self.worker = Worker::start(self.name, &self.program, &self.model).map_err(Error)?;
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

fn pieces(audio: &[f32]) -> Vec<Range<usize>> {
    let mut pieces = Vec::new();
    let mut start = 0;
    while audio.len() - start > PIECE_MAX {
        let mut quietest = (f32::INFINITY, start + PIECE_MIN);
        let mut at = start + PIECE_MIN;
        while at + QUIET <= start + PIECE_MAX {
            let energy: f32 = audio[at..at + QUIET].iter().map(|s| s * s).sum();
            if energy < quietest.0 {
                quietest = (energy, at);
            }
            at += QUIET_HOP;
        }
        let cut = quietest.1 + QUIET / 2;
        pieces.push(start..cut);
        start = cut;
    }
    pieces.push(start..audio.len());
    pieces
}

fn unspaced(language: &str) -> bool {
    matches!(
        language,
        "ja" | "zh" | "yue" | "th" | "lo" | "my" | "km" | "bo"
    )
}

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

    const PROMPTED: &str = r#"{"task":"recognition","sample_rate":16000,"languages":["en","ja"],"options":[{"name":"language"},{"name":"prompt"}]}"#;
    const HAAS: &str = r#"{"task":"recognition","languages":["ja"],"options":[{"name":"language"},{"name":"keywords"},{"name":"keywords_alpha"}]}"#;
    const PARAKEET: &str = r#"{"task":"recognition","languages":["en","de"],"options":[{"name":"language"},{"name":"timestamps"}]}"#;

    #[test]
    fn sends_the_audio_in_chunks_and_reads_the_text() {
        let program = fake_worker("prompted", PROMPTED);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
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
        assert_eq!(live.hear(&vec![0.1; LIVE_STEP / 2]).unwrap(), "");
        assert_eq!(live.hear(&vec![0.1; LIVE_STEP / 2]).unwrap(), "1 en");
        assert_eq!(live.hear(&[0.1; 100]).unwrap(), "1 en");
        assert_eq!(live.hear(&vec![0.1; 64_000]).unwrap(), "2 en");
        live.end();
        assert_eq!(live.hear(&[0.1; 100]).unwrap(), "");
    }

    fn talk(seconds: f32, pauses: &[f32]) -> Vec<f32> {
        let rate = crate::SAMPLE_RATE as f32;
        (0..(seconds * rate) as usize)
            .map(|i| {
                let t = i as f32 / rate;
                if pauses.iter().any(|p| (*p..*p + 0.3).contains(&t)) {
                    0.0
                } else {
                    0.3 * (t * 1_000.0).sin()
                }
            })
            .collect()
    }

    #[test]
    fn a_turn_is_read_whole_not_by_its_phrases() {
        let program = fake_worker("whole", HAAS);
        let asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        assert!(asr.whole_turns());
    }

    #[test]
    fn a_long_turn_is_cut_at_its_pauses() {
        let rate = crate::SAMPLE_RATE;
        let short = pieces(&talk(25.0, &[10.0]));
        assert_eq!((short.len(), short[0].clone()), (1, 0..PIECE_MAX));
        let audio = talk(60.0, &[7.0, 20.0, 41.0]);
        let cuts: Vec<usize> = pieces(&audio).iter().map(|p| p.end).collect();
        assert_eq!(cuts.len(), 3);
        for (cut, pause) in cuts.iter().zip([20.0_f32, 41.0]) {
            let middle = ((pause + 0.15) * rate as f32) as usize;
            assert!(cut.abs_diff(middle) <= rate / 20, "{cut} vs {middle}");
        }
        assert_eq!(cuts[2], audio.len());
        let flat = vec![0.3; rate * 60];
        assert!(pieces(&flat).iter().all(|p| p.len() <= PIECE_MAX));
    }

    #[test]
    fn a_long_turn_is_read_in_pieces_joined_as_the_language_writes() {
        let audio = talk(60.0, &[20.0, 41.0]);
        let chunks = |piece: &Range<usize>| piece.len().div_ceil(64_000);
        let expected = |between: &str, language: &str| {
            pieces(&audio)
                .iter()
                .map(|p| format!("{} {language}", chunks(p)))
                .collect::<Vec<_>>()
                .join(between)
        };
        let program = fake_worker("pieces-ja", HAAS);
        let mut haas = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        assert_eq!(haas.transcribe(&audio, "").unwrap(), expected("", "ja"));
        let program = fake_worker("pieces-en", PARAKEET);
        let mut parakeet = SpeechCpp::new(&program, Path::new("model.gguf"), "en").unwrap();
        assert_eq!(
            parakeet.transcribe(&audio, "").unwrap(),
            expected(" ", "en")
        );
    }

    #[test]
    fn while_a_long_turn_is_spoken_its_settled_pieces_are_read_once() {
        let audio = talk(60.0, &[20.0, 41.0]);
        let program = fake_worker("live-pieces", HAAS);
        let mut asr = SpeechCpp::new(&program, Path::new("model.gguf"), "ja").unwrap();
        let whole = asr.transcribe(&audio, "").unwrap();
        let live = asr.live().unwrap();
        let mut words = String::new();
        for part in audio.chunks(crate::SAMPLE_RATE / 10) {
            words = live.hear(part).unwrap();
        }
        assert!(
            words.starts_with(&whole[..whole.len() - 4]),
            "{words} / {whole}"
        );
        assert_eq!(asr.settled.len(), 2);
        asr.live().unwrap().end();
        assert!(asr.settled.is_empty());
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
        let error = SpeechCpp::named("FluidAudio", &program, Path::new("missing"), "ja")
            .err()
            .unwrap();
        assert_eq!(error.0, "FluidAudio: model_file: no such file");

        let missing = SpeechCpp::new(&dir.join("nothing"), Path::new("m.gguf"), "ja");
        assert!(missing.err().unwrap().0.starts_with("cannot run"));
    }
}
