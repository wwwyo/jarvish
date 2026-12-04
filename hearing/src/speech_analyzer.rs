//! Transcription with Apple's SpeechAnalyzer (macOS 26), built into macOS: nothing to download here. The first
//! time a language is used, macOS downloads its assets itself.
//!
//! It is in the build with the `apple-speech` feature on a Mac with the macOS 26 SDK (build.rs compiles
//! `swift/SpeechAnalyzer.swift` and links it). Anywhere else the engine is on the menu but [`status`] says why it
//! cannot be used, and [`SpeechAnalyzer::open`] refuses.
//!
//! Besides the words of a finished turn ([`Transcribe::transcribe`]), it hears the turn while it is spoken
//! ([`Transcribe::live`]): the words so far, with the system's volatile guess at the end, to show as the owner
//! talks. The final words still come from the whole turn, transcribed once when it ends (never cut at each pause,
//! where it hears only parts of every piece), so a guess reaches Jarvis only when the whole turn hears nothing.
//!
//! It takes no vocabulary hint.

use crate::Error;
use crate::transcribe::{Live, Transcribe};

/// Why SpeechAnalyzer cannot be used here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unavailable {
    /// This build has no SpeechAnalyzer (not a Mac, the `apple-speech` feature off, or an SDK older than 26).
    NotInThisBuild,
    /// This Mac runs a macOS older than 26.
    NeedsMacOs26,
    /// macOS 26, but the system says it cannot transcribe on this Mac.
    NotOnThisMac,
}

impl Unavailable {
    /// Stable, for the app: `not-in-this-build`, `needs-macos-26`, `not-on-this-mac`.
    pub fn code(self) -> &'static str {
        match self {
            Unavailable::NotInThisBuild => "not-in-this-build",
            Unavailable::NeedsMacOs26 => "needs-macos-26",
            Unavailable::NotOnThisMac => "not-on-this-mac",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Unavailable::NotInThisBuild => "SpeechAnalyzer is not in this build",
            Unavailable::NeedsMacOs26 => "SpeechAnalyzer needs macOS 26",
            Unavailable::NotOnThisMac => "SpeechAnalyzer is not available on this Mac",
        }
    }
}

/// The languages it is offered for (the system has more; [`SpeechAnalyzer::open`] asks it).
pub const LANGUAGES: &[&str] = &["en", "ja"];

/// Whether SpeechAnalyzer can be used here.
pub fn status() -> Result<(), Unavailable> {
    imp::status()
}

/// SpeechAnalyzer in one language, its assets installed.
pub struct SpeechAnalyzer {
    engine: imp::Engine,
    language: String,
    live: Option<imp::Live>,
}

impl SpeechAnalyzer {
    /// Opens `language` (a code such as `ja`), downloading its assets through macOS the first time; that can take
    /// a while.
    pub fn open(language: &str) -> Result<Self, Error> {
        status().map_err(|why| Error::new(why.message()))?;
        Ok(Self {
            engine: imp::Engine::open(language)?,
            language: language.into(),
            live: None,
        })
    }
}

impl Transcribe for SpeechAnalyzer {
    fn transcribe(&mut self, audio: &[f32], _vocabulary: &str) -> Result<String, Error> {
        self.engine.transcribe(audio)
    }

    fn set_language(&mut self, language: &str) -> Result<(), Error> {
        if language == self.language {
            return Ok(());
        }
        self.live = None;
        self.engine = imp::Engine::open(language)?;
        self.language = language.into();
        Ok(())
    }

    fn language(&self) -> &str {
        &self.language
    }

    fn live(&mut self) -> Option<&mut dyn Live> {
        Some(self)
    }

    /// Cut at every pause, each piece is analyzed on its own and loses its words at the edges, so most of a turn
    /// went missing.
    fn whole_turns(&self) -> bool {
        true
    }
}

impl Live for SpeechAnalyzer {
    fn hear(&mut self, audio: &[f32]) -> Result<String, Error> {
        if self.live.is_none() {
            self.live = Some(self.engine.live()?);
        }
        let heard = self.live.as_mut().expect("started above").feed(audio);
        if heard.is_err() {
            // Stopped: the next turn starts a new one.
            self.live = None;
        }
        heard
    }

    fn end(&mut self) {
        self.live = None;
    }
}

#[cfg(hearing_speech_analyzer)]
mod imp {
    use std::ffi::{CStr, CString, c_char, c_void};
    use std::ptr;

    use super::Unavailable;
    use crate::Error;

    unsafe extern "C" {
        fn hearing_sa_status() -> i32;
        fn hearing_sa_free(text: *mut c_char);
        fn hearing_sa_open(language: *const c_char, error: *mut *mut c_char) -> *mut c_void;
        fn hearing_sa_close(engine: *mut c_void);
        fn hearing_sa_transcribe(
            engine: *mut c_void,
            samples: *const f32,
            count: isize,
            error: *mut *mut c_char,
        ) -> *mut c_char;
        fn hearing_sa_live_start(engine: *mut c_void, error: *mut *mut c_char) -> *mut c_void;
        fn hearing_sa_live_feed(
            live: *mut c_void,
            samples: *const f32,
            count: isize,
            error: *mut *mut c_char,
        ) -> *mut c_char;
        fn hearing_sa_live_close(live: *mut c_void);
    }

    pub fn status() -> Result<(), Unavailable> {
        match unsafe { hearing_sa_status() } {
            0 => Ok(()),
            1 => Err(Unavailable::NeedsMacOs26),
            _ => Err(Unavailable::NotOnThisMac),
        }
    }

    /// Takes a string the Swift side made, freeing it.
    fn take(text: *mut c_char) -> Option<String> {
        if text.is_null() {
            return None;
        }
        let owned = unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned();
        unsafe { hearing_sa_free(text) };
        Some(owned)
    }

    /// The answer of a call that returns a string or sets `error`.
    fn answer(text: *mut c_char, error: *mut c_char) -> Result<String, Error> {
        let error = take(error);
        match take(text) {
            Some(text) => Ok(text),
            None => Err(Error(
                error.unwrap_or_else(|| "SpeechAnalyzer failed".into()),
            )),
        }
    }

    pub struct Engine(*mut c_void);

    // The Swift engine holds only its locale and is used by one thread at a time.
    unsafe impl Send for Engine {}

    impl Engine {
        pub fn open(language: &str) -> Result<Self, Error> {
            let language = CString::new(language).map_err(|_| Error::new("not a language"))?;
            let mut error = ptr::null_mut();
            let engine = unsafe { hearing_sa_open(language.as_ptr(), &mut error) };
            if engine.is_null() {
                return Err(Error(
                    take(error).unwrap_or_else(|| "SpeechAnalyzer failed to open".into()),
                ));
            }
            take(error);
            Ok(Self(engine))
        }

        pub fn transcribe(&mut self, audio: &[f32]) -> Result<String, Error> {
            let mut error = ptr::null_mut();
            let text = unsafe {
                hearing_sa_transcribe(self.0, audio.as_ptr(), audio.len() as isize, &mut error)
            };
            answer(text, error)
        }

        pub fn live(&mut self) -> Result<Live, Error> {
            let mut error = ptr::null_mut();
            let live = unsafe { hearing_sa_live_start(self.0, &mut error) };
            if live.is_null() {
                return Err(Error(
                    take(error).unwrap_or_else(|| "SpeechAnalyzer failed to listen".into()),
                ));
            }
            take(error);
            Ok(Live(live))
        }
    }

    impl Drop for Engine {
        fn drop(&mut self) {
            unsafe { hearing_sa_close(self.0) };
        }
    }

    pub struct Live(*mut c_void);

    // Its Swift side guards its own state with a lock.
    unsafe impl Send for Live {}

    impl Live {
        pub fn feed(&mut self, audio: &[f32]) -> Result<String, Error> {
            let mut error = ptr::null_mut();
            let text = unsafe {
                hearing_sa_live_feed(self.0, audio.as_ptr(), audio.len() as isize, &mut error)
            };
            answer(text, error)
        }
    }

    impl Drop for Live {
        fn drop(&mut self) {
            unsafe { hearing_sa_live_close(self.0) };
        }
    }
}

#[cfg(not(hearing_speech_analyzer))]
mod imp {
    use super::Unavailable;
    use crate::Error;

    pub fn status() -> Result<(), Unavailable> {
        Err(Unavailable::NotInThisBuild)
    }

    pub enum Engine {}
    pub enum Live {}

    impl Engine {
        pub fn open(_language: &str) -> Result<Self, Error> {
            Err(Error::new(Unavailable::NotInThisBuild.message()))
        }

        pub fn transcribe(&mut self, _audio: &[f32]) -> Result<String, Error> {
            match *self {}
        }

        pub fn live(&mut self) -> Result<Live, Error> {
            match *self {}
        }
    }

    impl Live {
        pub fn feed(&mut self, _audio: &[f32]) -> Result<String, Error> {
            match *self {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_why_it_cannot_run() {
        match status() {
            Ok(()) => {}
            Err(why) => {
                assert!(!why.code().is_empty());
                let err = SpeechAnalyzer::open("ja").err().expect("refused");
                assert_eq!(err.0, why.message());
            }
        }
        assert_eq!(Unavailable::NeedsMacOs26.code(), "needs-macos-26");
    }

    /// Transcribes a sentence macOS's `say` reads, on a Mac with macOS 26 (downloads the English assets):
    /// `cargo test --features apple-speech -- --ignored speech_analyzer`.
    #[cfg(hearing_speech_analyzer)]
    #[test]
    #[ignore = "needs macOS 26 and downloads the system's speech assets"]
    fn speech_analyzer_hears_say() {
        let audio = said("The quick brown fox jumps over the lazy dog.");
        let mut engine = SpeechAnalyzer::open("en").unwrap();
        let text = engine.transcribe(&audio, "").unwrap().to_lowercase();
        assert!(text.contains("fox") && text.contains("dog"), "{text}");

        let live = engine.live().unwrap();
        let silence = [0.0f32; 1_600];
        let mut heard = String::new();
        for chunk in audio
            .chunks(1_600)
            .chain(std::iter::repeat_n(&silence[..], 10))
        {
            heard = live.hear(chunk).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(heard.to_lowercase().contains("fox"), "{heard}");
        live.end();
    }

    /// 16 kHz mono floats of `text` read by macOS's `say`.
    #[cfg(hearing_speech_analyzer)]
    fn said(text: &str) -> Vec<f32> {
        let path = std::env::temp_dir().join(format!("hearing-said-{}.wav", std::process::id()));
        let status = std::process::Command::new("say")
            .args(["--file-format=WAVE", "--data-format=LEI16@16000", "-o"])
            .arg(&path)
            .arg(text)
            .status()
            .unwrap();
        assert!(status.success());
        let bytes = std::fs::read(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        let data = bytes
            .windows(4)
            .position(|w| w == b"data")
            .expect("a data chunk")
            + 8;
        bytes[data..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0)
            .collect()
    }
}
