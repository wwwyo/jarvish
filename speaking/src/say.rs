//! macOS's `say`: the voices installed on the Mac, in many languages.
//!
//! The text goes in on standard input, so nothing in it can be read as an
//! option, and the speech comes out as a 16-bit WAV file that is read back
//! and removed.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::{Error, Speak, Voice};

pub struct Say {
    /// The program, `/usr/bin/say` on a Mac.
    pub program: PathBuf,
    /// Words per minute; the voice's own pace when `None`.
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

impl Say {
    /// The command that writes `voice` reading standard input to `out`.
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

/// The voice macOS speaks each language with by default: first in its
/// list, and the one picked when the owner has picked none.
const USUAL: &[(&str, &str)] = &[
    ("en", "Samantha"),
    ("ja", "Kyoko"),
    ("zh", "Tingting"),
    ("ko", "Yuna"),
    ("fr", "Thomas"),
    ("de", "Anna"),
    ("es", "Mónica"),
    ("it", "Alice"),
    ("pt", "Luciana"),
    ("nl", "Xander"),
    ("ru", "Milena"),
    ("sv", "Alva"),
];

/// The character voices macOS has in many languages (Eddy, Flo, …), which
/// sound alike in every one of them.
const CHARACTERS: &[&str] = &[
    "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley",
];

/// The novelty voices (sound effects and singing), last of all.
const NOVELTY: &[&str] = &[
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
    "Organ",
    "Ralph",
    "Superstar",
    "Trinoids",
    "Whisper",
    "Wobble",
    "Zarvox",
];

/// Puts the voices in the order people expect rather than `say`'s
/// alphabetical one: each language's usual voice first (Kyoko for Japanese,
/// Samantha for English), then its other voices, then the character voices
/// and the novelty ones last. Within each, `say`'s order stays.
pub fn common_order(voices: &mut [Voice]) {
    voices.sort_by_key(|v| {
        // "Eddy (Japanese (Japan))", "Kyoko (Enhanced)": the name before the brackets.
        let base = v.name.split(" (").next().unwrap_or(&v.name).trim();
        let usual = USUAL
            .iter()
            .any(|(language, name)| *language == v.language && *name == base);
        if usual {
            // The plain voice before its Enhanced or Premium downloads.
            if base == v.name { 0 } else { 1 }
        } else if NOVELTY.contains(&base) {
            4
        } else if CHARACTERS.contains(&base) {
            3
        } else {
            2
        }
    });
}

/// Reads `say -v ?`: `Name   locale   # sample sentence`, where the name may
/// hold spaces and brackets.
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
                name: name.to_string(),
                language,
            })
        })
        .collect()
}

impl Speak for Say {
    fn voices(&mut self) -> Result<Vec<Voice>, Error> {
        let out = Command::new(&self.program)
            .args(["-v", "?"])
            .output()
            .map_err(|e| Error(format!("cannot run {}: {e}", self.program.display())))?;
        if !out.status.success() {
            return Err(Error::new("say could not list its voices"));
        }
        let mut voices = parse_voices(&String::from_utf8_lossy(&out.stdout));
        common_order(&mut voices);
        Ok(voices)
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
        // On a failed write, still wait for say and remove its file; its
        // stderr says why it stopped reading.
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
    fn the_usual_voice_comes_first_and_the_novelty_ones_last() {
        let v = |name: &str, language: &str| Voice {
            id: name.to_string(),
            name: name.to_string(),
            language: language.to_string(),
        };
        let mut voices = vec![
            v("Albert", "en"),
            v("Eddy (Japanese (Japan))", "ja"),
            v("Flo (Japanese (Japan))", "ja"),
            v("Kyoko", "ja"),
            v("Kyoko (Enhanced)", "ja"),
            v("Otoya", "ja"),
            v("Reed (English (US))", "en"),
            v("Samantha", "en"),
            v("Daniel", "en"),
            v("Zarvox", "en"),
        ];
        common_order(&mut voices);
        let names: Vec<&str> = voices.iter().map(|v| v.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "Kyoko",
                "Samantha",
                "Kyoko (Enhanced)",
                "Otoya",
                "Daniel",
                "Eddy (Japanese (Japan))",
                "Flo (Japanese (Japan))",
                "Reed (English (US))",
                "Albert",
                "Zarvox"
            ]
        );
        assert_eq!(crate::voice_for(&voices, None, "ja").unwrap().id, "Kyoko");
    }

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
