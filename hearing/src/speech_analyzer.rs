use crate::Error;
use crate::transcribe::{Live, Transcribe};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unavailable {
    NotInThisBuild,
    NeedsMacOs26,
    NotOnThisMac,
}

impl Unavailable {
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

pub const LANGUAGES: &[&str] = &["en", "ja"];

pub fn status() -> Result<(), Unavailable> {
    imp::status()
}

pub struct SpeechAnalyzer {
    engine: imp::Engine,
    language: String,
    live: Option<imp::Live>,
}

impl SpeechAnalyzer {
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
