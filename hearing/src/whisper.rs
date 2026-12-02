//! Transcription with whisper.cpp (large-v3-turbo, multilingual), on Metal
//! with the `metal` feature.
//!
//! Whisper is told the language the owner chose; it does not guess it, so a
//! short 「うん」 is not heard as some other language.
//!
//! The model is a whisper.cpp `ggml` file (for example `ggml-large-v3-turbo.bin`)
//! the app keeps on disk. Words the owner wants heard right can be given as the
//! initial prompt, which nudges Whisper toward their spelling.

use std::path::Path;

use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState,
};

use crate::Error;
use crate::transcribe::Transcribe;

impl From<whisper_rs::WhisperError> for Error {
    fn from(e: whisper_rs::WhisperError) -> Self {
        Error(format!("whisper.cpp: {e}"))
    }
}

#[derive(Debug, Clone)]
pub struct TranscriberOptions {
    /// Run on the GPU (Metal on a Mac, when built with the `metal` feature).
    pub gpu: bool,
    /// The owner's language as a Whisper code (`en`, `ja`, ...); English by
    /// default. Change it with [`Transcriber::set_language`].
    pub language: String,
    /// CPU threads for the parts that run on the CPU.
    pub threads: i32,
}

impl Default for TranscriberOptions {
    fn default() -> Self {
        Self {
            gpu: cfg!(feature = "metal"),
            language: crate::DEFAULT_LANGUAGE.into(),
            threads: 4,
        }
    }
}

/// One loaded Whisper model.
pub struct Transcriber {
    // The state borrows nothing from the context, but must not outlive it.
    state: WhisperState,
    _context: WhisperContext,
    options: TranscriberOptions,
}

impl Transcriber {
    pub fn new(model: impl AsRef<Path>, options: TranscriberOptions) -> Result<Self, Error> {
        let mut params = WhisperContextParameters::default();
        params.use_gpu(options.gpu);
        let context = WhisperContext::new_with_params(model.as_ref(), params)
            .map_err(|e| Error(format!("cannot load {}: {e}", model.as_ref().display())))?;
        let state = context.create_state()?;
        let language = options.language.clone();
        let mut transcriber = Self {
            state,
            _context: context,
            options,
        };
        Transcribe::set_language(&mut transcriber, &language)?;
        Ok(transcriber)
    }
}

impl Transcribe for Transcriber {
    /// Uses `language` (a Whisper code such as `en` or `ja`) from now on.
    fn set_language(&mut self, language: &str) -> Result<(), Error> {
        if whisper_rs::get_lang_id(language).is_none() {
            return Err(Error(format!(
                "Whisper does not know the language {language:?}"
            )));
        }
        self.options.language = language.into();
        Ok(())
    }

    /// The language Whisper is told.
    fn language(&self) -> &str {
        &self.options.language
    }

    /// `vocabulary` is given to Whisper as the text that came before, which
    /// nudges it toward those spellings.
    fn transcribe(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error> {
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some(&self.options.language));
        params.set_n_threads(self.options.threads);
        params.set_no_context(true);
        params.set_suppress_blank(true);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_special(false);
        params.set_print_timestamps(false);
        if !vocabulary.is_empty() {
            params.set_initial_prompt(vocabulary);
        }
        self.state.full(params, audio)?;
        let mut text = String::new();
        for segment in self.state.as_iter() {
            text.push_str(&segment.to_str_lossy()?);
        }
        Ok(text.trim().to_string())
    }
}
