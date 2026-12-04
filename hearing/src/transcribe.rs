//! Turning a finished turn into words, with whichever engine the owner chose.
//!
//! Every engine takes the owner's language from outside (it never guesses
//! it) and 16 kHz mono audio. [`crate::models`] lists the engines' models and
//! opens the chosen one as a `Box<dyn Transcribe>`.

use crate::Error;

/// A speech-to-text engine with one model loaded.
pub trait Transcribe: Send {
    /// The words in `audio` (16 kHz mono). `vocabulary` is words the owner
    /// wants heard right (names, terms), a line each: the word, then `=` and
    /// the other ways it comes out, comma-separated (`風土記=ふどき,不動機`);
    /// engines that cannot use it ignore it.
    fn transcribe(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error>;

    /// Uses `language` (a code such as `en` or `ja`) from now on. Refused when
    /// the model does not know it.
    fn set_language(&mut self, language: &str) -> Result<(), Error>;

    /// The language in use.
    fn language(&self) -> &str;

    /// Engines that can hear a turn while it is spoken return that side of
    /// themselves; the others nothing.
    fn live(&mut self) -> Option<&mut dyn Live> {
        None
    }

    /// Whether a turn's words should come from the whole turn, transcribed
    /// once when it ends, rather than from its phrases (the talk between two
    /// pauses). True for an engine that hears only parts of short pieces.
    fn whole_turns(&self) -> bool {
        false
    }
}

/// Hearing a turn while the owner speaks it, to show the words as they come.
/// The turn's final words still come from [`Transcribe::transcribe`].
pub trait Live {
    /// More of the turn (16 kHz mono, in order). Returns the words heard so
    /// far in this turn; the end may still change.
    fn hear(&mut self, audio: &[f32]) -> Result<String, Error>;

    /// The turn is over (or dropped); the next [`Live::hear`] starts another.
    fn end(&mut self);
}
