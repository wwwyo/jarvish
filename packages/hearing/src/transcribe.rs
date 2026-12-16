use crate::Error;

pub trait Transcribe: Send {
    fn transcribe(&mut self, audio: &[f32], vocabulary: &str) -> Result<String, Error>;

    fn set_language(&mut self, language: &str) -> Result<(), Error>;

    fn language(&self) -> &str;

    fn live(&mut self) -> Option<&mut dyn Live> {
        None
    }

    fn whole_turns(&self) -> bool {
        false
    }
}

pub trait Live {
    fn hear(&mut self, audio: &[f32]) -> Result<String, Error>;

    fn end(&mut self);
}
