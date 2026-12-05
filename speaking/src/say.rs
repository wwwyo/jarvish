use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::{Error, Speak, Voice};

pub struct Say {
    pub program: PathBuf,
    pub rate: Option<u32>,
}

impl Default for Say {
    fn default() -> Self {
        Self {
            program: "/usr/bin/say".into(),
            rate: None,
        }
    }
}

static NEXT: AtomicU64 = AtomicU64::new(0);

const PACE_WPM: f32 = 185.0;

const USUAL: &[(&str, &str)] = &[("en", "Samantha"), ("ja", "Kyoko")];

const CHARACTERS: &[&str] = &[
    "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley",
];

const NOVELTIES: &[&str] = &[
    "Albert",
    "Bad News",
    "Bahh",
    "Bells",
    "Boing",
    "Bubbles",
    "Cellos",
    "Fred",
    "Good News",
    "Jester",
    "Junior",
    "Kathy",
    "Organ",
    "Ralph",
    "Superstar",
    "Trinoids",
    "Whisper",
    "Wobble",
    "Zarvox",
];

fn rank(voice: &Voice) -> (u8, u8) {
    let shown = shown_name(&voice.id);
    let base = shown.split(" (").next().unwrap_or(shown);
    if USUAL.contains(&(voice.language.as_str(), base)) {
        let quality = if shown.ends_with("(Premium)") {
            0
        } else if shown.ends_with("(Enhanced)") {
            1
        } else {
            2
        };
        (0, quality)
    } else if NOVELTIES.contains(&base) {
        (3, 0)
    } else if CHARACTERS.contains(&base) {
        (2, 0)
    } else {
        (1, 0)
    }
}

pub fn usual_order(mut voices: Vec<Voice>) -> Vec<Voice> {
    voices.sort_by_key(rank);
    let mut seen = std::collections::HashSet::new();
    voices.retain(|v| seen.insert(v.id.clone()));
    let mut shown = std::collections::HashMap::new();
    for v in &voices {
        *shown
            .entry((v.language.clone(), v.name.clone()))
            .or_insert(0) += 1;
    }
    for v in &mut voices {
        if shown[&(v.language.clone(), v.name.clone())] > 1 {
            v.name = v.id.clone();
        }
    }
    voices
}

pub fn shown_name(name: &str) -> &str {
    if !name.ends_with(')') {
        return name;
    }
    let mut depth = 0usize;
    let mut nested = false;
    for (at, c) in name.char_indices().rev() {
        match c {
            ')' | '）' => {
                depth += 1;
                if depth > 1 {
                    nested = true;
                }
            }
            '(' | '（' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    let base = name[..at].trim_end();
                    let spaced = name[..at].ends_with(' ');
                    return if nested && spaced && !base.is_empty() {
                        base
                    } else {
                        name
                    };
                }
            }
            _ => {}
        }
    }
    name
}

impl Say {
    pub fn command(&self, voice: &str, out: &std::path::Path) -> Command {
        let mut c = Command::new(&self.program);
        c.arg("-v").arg(voice);
        if let Some(rate) = self.rate {
            c.arg("-r").arg(rate.to_string());
        }
        c.arg("--file-format=WAVE")
            .arg("--data-format=LEI16@24000")
            .arg("-o")
            .arg(out)
            .arg("-f")
            .arg("-");
        c
    }
}

pub fn parse_voices(listing: &str) -> Vec<Voice> {
    listing
        .lines()
        .filter_map(|line| {
            let left = line.split_once('#').map_or(line, |(l, _)| l).trim_end();
            let (name, locale) = left.rsplit_once(char::is_whitespace)?;
            let name = name.trim();
            if name.is_empty() || !locale.contains(['_', '-']) {
                return None;
            }
            let language = locale.split(['_', '-']).next()?.to_lowercase();
            Some(Voice {
                id: name.to_string(),
                name: shown_name(name).to_string(),
                language,
            })
        })
        .collect()
}

impl Speak for Say {
    fn set_speed(&mut self, speed: f32) {
        let speed = crate::clamp_speed(speed);
        self.rate = if (speed - 1.0).abs() < f32::EPSILON {
            None
        } else {
            Some((PACE_WPM * speed).round() as u32)
        };
    }

    fn voices(&mut self) -> Result<Vec<Voice>, Error> {
        let out = Command::new(&self.program)
            .args(["-v", "?"])
            .output()
            .map_err(|e| Error(format!("cannot run {}: {e}", self.program.display())))?;
        if !out.status.success() {
            return Err(Error::new("say could not list its voices"));
        }
        Ok(usual_order(parse_voices(&String::from_utf8_lossy(
            &out.stdout,
        ))))
    }

    fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error> {
        let out = std::env::temp_dir().join(format!(
            "speaking-{}-{}.wav",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut child = self
            .command(voice, &out)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error(format!("cannot run {}: {e}", self.program.display())))?;
        let written = match child.stdin.take() {
            Some(mut stdin) => stdin.write_all(text.as_bytes()),
            None => Ok(()),
        };
        let done = child.wait_with_output();
        let wav = std::fs::read(&out);
        let _ = std::fs::remove_file(&out);
        let done = done.map_err(|e| Error(format!("say: {e}")))?;
        if !done.status.success() {
            return Err(Error(format!(
                "say failed: {}",
                String::from_utf8_lossy(&done.stderr).trim()
            )));
        }
        written.map_err(|e| Error(format!("say: {e}")))?;
        wav.map_err(|e| Error(format!("say wrote nothing: {e}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_listing_is_read() {
        let listing = "Albert              en_US    # Hello! My name is Albert.\n\
                       Eddy (English (US)) en_US    # Hello! My name is Eddy.\n\
                       Kyoko               ja_JP    # こんにちは、私の名前はKyokoです。\n\
                       Flo (French (France)) fr_FR  # Bonjour, je m’appelle Flo.\n\
                       \n";
        let voices = parse_voices(listing);
        let got: Vec<(&str, &str)> = voices
            .iter()
            .map(|v| (v.id.as_str(), v.language.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                ("Albert", "en"),
                ("Eddy (English (US))", "en"),
                ("Kyoko", "ja"),
                ("Flo (French (France))", "fr")
            ]
        );
    }

    #[test]
    fn the_usual_voice_comes_first_not_the_first_name() {
        let listing = "Albert              en_US    # Hello! My name is Albert.\n\
                       Bells               en_US    # Hello! My name is Bells.\n\
                       Daniel              en_GB    # Hello! My name is Daniel.\n\
                       Eddy (English (US)) en_US    # Hello! My name is Eddy.\n\
                       Eddy (Japanese (Japan)) ja_JP # こんにちは、私の名前はEddyです。\n\
                       Flo (Japanese (Japan)) ja_JP # こんにちは、私の名前はFloです。\n\
                       Grandma (Japanese (Japan)) ja_JP # こんにちは、私の名前はGrandmaです。\n\
                       Kyoko               ja_JP    # こんにちは、私の名前はKyokoです。\n\
                       Kyoko (Enhanced)    ja_JP    # こんにちは、私の名前はKyokoです。\n\
                       Otoya               ja_JP    # こんにちは、私の名前はOtoyaです。\n\
                       Samantha            en_US    # Hello! My name is Samantha.\n\
                       Zarvox              en_US    # Hello! My name is Zarvox.\n";
        let voices = usual_order(parse_voices(listing));
        let of = |language: &str| -> Vec<&str> {
            voices
                .iter()
                .filter(|v| v.language == language)
                .map(|v| v.id.as_str())
                .collect()
        };
        assert_eq!(
            of("ja"),
            [
                "Kyoko (Enhanced)",
                "Kyoko",
                "Otoya",
                "Eddy (Japanese (Japan))",
                "Flo (Japanese (Japan))",
                "Grandma (Japanese (Japan))"
            ]
        );
        assert_eq!(
            of("en"),
            [
                "Samantha",
                "Daniel",
                "Eddy (English (US))",
                "Albert",
                "Bells",
                "Zarvox"
            ]
        );
        assert_eq!(
            crate::voice_for(&voices, None, "ja").unwrap().id,
            "Kyoko (Enhanced)"
        );
        assert_eq!(
            crate::voice_for(&voices, None, "en").unwrap().id,
            "Samantha"
        );
    }

    #[test]
    fn the_language_after_a_name_is_not_shown() {
        assert_eq!(shown_name("Eddy (English (US))"), "Eddy");
        assert_eq!(shown_name("Kyoko (日本語（日本）)"), "Kyoko");
        assert_eq!(shown_name("Kyoko (Enhanced)"), "Kyoko (Enhanced)");
        assert_eq!(
            shown_name("Kyoko (Enhanced) (日本語（日本）)"),
            "Kyoko (Enhanced)"
        );
        assert_eq!(
            shown_name("Kyoko (Premium) (English (US))"),
            "Kyoko (Premium)"
        );
        assert_eq!(shown_name("Bad News"), "Bad News");
    }

    #[test]
    fn a_voice_listed_twice_shows_once() {
        let listing = "Kyoko (日本語（日本）) ja_JP # こんにちは。\n\
                       Kyoko (日本語（日本）) ja_JP # こんにちは。\n\
                       Kyoko (Enhanced) (日本語（日本）) ja_JP # こんにちは。\n\
                       Eddy (日本語（日本）) ja_JP # こんにちは。\n\
                       Eddy (英語（米国）) en_US # Hello.\n\
                       Eddy (英語（英国）) en_GB # Hello.\n";
        let voices = usual_order(parse_voices(listing));
        let got: Vec<(&str, &str, &str)> = voices
            .iter()
            .map(|v| (v.id.as_str(), v.name.as_str(), v.language.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                (
                    "Kyoko (Enhanced) (日本語（日本）)",
                    "Kyoko (Enhanced)",
                    "ja"
                ),
                ("Kyoko (日本語（日本）)", "Kyoko", "ja"),
                ("Eddy (日本語（日本）)", "Eddy", "ja"),
                ("Eddy (英語（米国）)", "Eddy (英語（米国）)", "en"),
                ("Eddy (英語（英国）)", "Eddy (英語（英国）)", "en"),
            ]
        );
    }

    #[test]
    fn without_the_usual_voice_the_plain_ones_come_first() {
        let listing = "Eddy (Japanese (Japan)) ja_JP # こんにちは。\n\
                       Otoya               ja_JP    # こんにちは。\n";
        let voices = usual_order(parse_voices(listing));
        assert_eq!(crate::voice_for(&voices, None, "ja").unwrap().id, "Otoya");
    }

    #[test]
    fn text_goes_in_on_stdin_never_as_an_argument() {
        let say = Say {
            program: "/usr/bin/say".into(),
            rate: Some(200),
        };
        let c = say.command("Kyoko", std::path::Path::new("/tmp/x.wav"));
        let args: Vec<_> = c
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            [
                "-v",
                "Kyoko",
                "-r",
                "200",
                "--file-format=WAVE",
                "--data-format=LEI16@24000",
                "-o",
                "/tmp/x.wav",
                "-f",
                "-"
            ]
        );
    }

    #[test]
    fn speed_sets_the_rate() {
        let mut say = Say::default();
        say.set_speed(1.5);
        assert_eq!(say.rate, Some(278));
        say.set_speed(1.0);
        assert_eq!(say.rate, None);
    }

    #[cfg(unix)]
    #[test]
    fn a_say_that_stops_early_is_reported_and_waited_for() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("speaking-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let program = dir.join("say");
        std::fs::write(&program, "#!/bin/sh\necho 'no such voice' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut say = Say {
            program: program.clone(),
            rate: None,
        };
        // More than a pipe holds, so writing fails once the program has gone.
        let err = say.synthesize(&"a".repeat(1 << 20), "Nobody").unwrap_err();
        assert!(err.0.contains("no such voice"), "{}", err.0);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
