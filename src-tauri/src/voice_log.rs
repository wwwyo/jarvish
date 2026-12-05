// What the listener decided about the owner's talk, a line each, in voice.log in the data folder: when they started
// and stopped, what the turn model said about each pause it was asked about (its probability, the threshold and how
// long the silence was) and how the turn ended. Debug mode's debug_logs reads it, so the threshold and the wait can
// be tuned from what the model really says. No audio and no words go in it. It is kept small: past LOG_MAX it moves
// to voice.log.1 and starts again.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// How big voice.log grows before it moves to voice.log.1.
const LOG_MAX: u64 = 256 * 1024;

#[derive(Default)]
pub struct VoiceLog {
    path: Option<PathBuf>,
}

impl VoiceLog {
    /// voice.log in `dir`.
    pub fn at(dir: &Path) -> Self {
        Self {
            path: Some(dir.join("voice.log")),
        }
    }

    /// Adds one line, with the time. A log that cannot be written is left alone: hearing goes on.
    pub fn line(&self, text: &str) {
        let Some(path) = &self.path else {
            return;
        };
        if fs::metadata(path).is_ok_and(|meta| meta.len() > LOG_MAX) {
            let _ = fs::rename(path, path.with_extension("log.1"));
        }
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        if let Ok(mut file) = options.open(path) {
            let _ = writeln!(file, "{} {text}", utc_now());
        }
    }
}

/// Now in UTC, to the millisecond: 2026-12-05T03:25:44.123Z.
pub(crate) fn utc_now() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    utc(now.as_secs(), now.subsec_millis())
}

fn utc(secs: u64, millis: u32) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    // Days to a civil date (Howard Hinnant's days_from_civil, backwards).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_read_as_utc() {
        assert_eq!(utc(0, 0), "1970-01-01T00:00:00.000Z");
        assert_eq!(utc(1_796_441_144, 123), "2026-12-05T03:25:44.123Z");
        assert_eq!(utc(951_782_400, 5), "2000-02-29T00:00:00.005Z");
    }

    #[test]
    fn writes_lines_and_moves_a_full_log_aside() {
        let dir = std::env::temp_dir().join(format!("jarvis-voice-log-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let log = VoiceLog::at(&dir);
        log.line("talk started");
        log.line("pause 0.80 s: p=0.41, needs > 0.70: the turn goes on");
        let body = fs::read_to_string(dir.join("voice.log")).unwrap();
        assert_eq!(body.lines().count(), 2);
        assert!(body.lines().nth(1).unwrap().ends_with("the turn goes on"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join("voice.log"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        fs::write(dir.join("voice.log"), vec![b'x'; LOG_MAX as usize + 1]).unwrap();
        log.line("after");
        assert!(dir.join("voice.log.1").is_file());
        assert_eq!(
            fs::read_to_string(dir.join("voice.log"))
                .unwrap()
                .lines()
                .count(),
            1
        );
        fs::remove_dir_all(&dir).unwrap();
        // Nowhere to write: nothing happens.
        VoiceLog::default().line("lost");
    }
}
