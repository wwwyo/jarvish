//! Turning a finished turn into words, with whichever engine the owner chose.
//!
//! Every engine takes the owner's language from outside (it never guesses
//! it) and 16 kHz mono audio. [`crate::models`] lists the engines' models and
//! opens the chosen one as a `Box<dyn Transcribe>`.

use crate::Error;

/// A speech-to-text engine with one model loaded.
pub trait Transcribe: Send {
    /// The words in `audio` (16 kHz mono). `vocabulary` is words the owner
    /// wants heard right (names, terms); engines that cannot use it ignore it.
    fn transcribe(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error>;

    /// Uses `language` (a code such as `en` or `ja`) from now on. Refused when
    /// the model does not know it.
    fn set_language(&mut self, language: &str) -> Result<(), Error>;

    /// The language in use.
    fn language(&self) -> &str;
}
