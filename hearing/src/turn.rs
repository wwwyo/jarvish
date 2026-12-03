//! Whether the owner has finished their turn.
//!
//! Audio is kept from a little before the owner started talking. Each time the
//! VAD says they stopped, a turn model (Smart Turn) looks at the last 8 s and
//! says whether the sentence sounds finished. If it does not, the turn stays
//! open until they talk again or stay silent for `stop_secs` (3 s), which ends
//! it anyway. This follows Pipecat's `BaseSmartTurn` and its turn-analyzer stop
//! strategy, counting time in samples instead of the clock so it is the same on
//! every run.
//!
//! The turn is also cut into phrases at each pause, as Pipecat's segmented
//! speech-to-text does: [`TurnDetector::take_phrase`] gives the talk since the
//! last phrase, so its words can be had while the turn goes on.

use crate::{Error, SAMPLE_RATE};

/// A model that says how likely a stretch of speech is a finished turn.
pub trait TurnModel: Send {
    /// The probability that `audio` (16 kHz, at most [`TurnParams::max_duration_secs`])
    /// ends a turn.
    fn probability(&mut self, audio: &[f32]) -> Result<f32, Error>;
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TurnParams {
    /// Silence that ends a turn even when the model thinks it is unfinished.
    pub stop_secs: f32,
    /// Audio kept from before talking started (plus the VAD's start time).
    pub pre_speech_ms: f32,
    /// The longest stretch the model looks at (its last seconds).
    pub max_duration_secs: f32,
    /// Probability above which the turn is finished.
    pub threshold: f32,
    /// The longest turn kept for transcription; older audio is dropped.
    pub max_turn_secs: f32,
}

impl Default for TurnParams {
    fn default() -> Self {
        Self {
            stop_secs: 3.0,
            pre_speech_ms: 500.0,
            max_duration_secs: 8.0,
            threshold: 0.5,
            max_turn_secs: 120.0,
        }
    }
}

/// How a turn ended.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnEnd {
    /// The whole turn, from a little before the first word.
    pub audio: Vec<f32>,
    /// The model's probability, or `None` when silence ended the turn.
    pub probability: Option<f32>,
    /// The end of the turn not yet taken as a phrase ([`TurnDetector::take_phrase`]),
    /// from a little before its first word; empty when every phrase was taken.
    pub rest: Vec<f32>,
}

pub struct TurnDetector {
    model: Box<dyn TurnModel>,
    params: TurnParams,
    buffer: Vec<f32>,
    /// Sample index (since the stream began) of `buffer[0]`.
    buffer_start: u64,
    /// Sample index of the first speech of this turn.
    speech_start: Option<u64>,
    speech_triggered: bool,
    silence: u64,
    vad_start_secs: f32,
    /// Sample index of the first speech since the last phrase was taken.
    phrase_start: Option<u64>,
    /// Sample index where the last phrase ended; the next one starts no earlier.
    phrase_floor: u64,
}

impl TurnDetector {
    pub fn new(model: Box<dyn TurnModel>, params: TurnParams) -> Self {
        Self {
            model,
            params,
            buffer: Vec::new(),
            buffer_start: 0,
            speech_start: None,
            speech_triggered: false,
            silence: 0,
            vad_start_secs: 0.0,
            phrase_start: None,
            phrase_floor: 0,
        }
    }

    pub fn params(&self) -> TurnParams {
        self.params
    }

    /// How long the VAD waits before it says talking started; that much more
    /// audio is kept before the first word.
    pub fn set_vad_start_secs(&mut self, secs: f32) {
        self.vad_start_secs = secs;
    }

    /// Whether a turn is open (talking started and has not ended).
    pub fn in_turn(&self) -> bool {
        self.speech_triggered
    }

    fn end(&self) -> u64 {
        self.buffer_start + self.buffer.len() as u64
    }

    /// Adds audio. `talking` is the VAD's view of it. Returns the turn when
    /// silence alone ended it.
    pub fn append(&mut self, samples: &[f32], talking: bool) -> Option<TurnEnd> {
        let at = self.end();
        self.buffer.extend_from_slice(samples);
        if talking {
            self.silence = 0;
            self.speech_triggered = true;
            self.speech_start.get_or_insert(at);
            self.phrase_start.get_or_insert(at);
        } else if self.speech_triggered {
            self.silence += samples.len() as u64;
            if self.silence as f32 >= self.params.stop_secs * SAMPLE_RATE as f32 {
                let audio = self.segment().to_vec();
                let rest = self.phrase().to_vec();
                self.clear();
                return Some(TurnEnd {
                    audio,
                    probability: None,
                    rest,
                });
            }
        } else {
            let keep = (self.params.pre_speech_ms / 1000.0
                + self.params.stop_secs
                + self.params.max_duration_secs)
                * SAMPLE_RATE as f32;
            self.trim_to(keep as usize);
        }
        if self.speech_triggered {
            self.trim_to((self.params.max_turn_secs * SAMPLE_RATE as f32) as usize);
        }
        None
    }

    fn trim_to(&mut self, keep: usize) {
        if self.buffer.len() > keep {
            let extra = self.buffer.len() - keep;
            self.buffer.drain(..extra);
            self.buffer_start += extra as u64;
        }
    }

    /// The turn's audio so far, from a little before its first word.
    pub fn segment(&self) -> &[f32] {
        &self.buffer[self.segment_start()..]
    }

    fn segment_start(&self) -> usize {
        self.start_from(self.speech_start, self.buffer_start)
    }

    /// Where audio kept for speech that started at `start` begins in the
    /// buffer: a little before it, but not before `floor`.
    fn start_from(&self, start: Option<u64>, floor: u64) -> usize {
        let Some(start) = start else {
            return self.buffer.len();
        };
        let pre = ((self.params.pre_speech_ms / 1000.0 + self.vad_start_secs) * SAMPLE_RATE as f32)
            as u64;
        let from = start
            .saturating_sub(pre)
            .max(floor)
            .max(self.buffer_start)
            .min(self.end());
        (from - self.buffer_start) as usize
    }

    /// The talk since the last phrase was taken, from a little before its
    /// first word; empty when nobody has talked since.
    fn phrase(&self) -> &[f32] {
        &self.buffer[self.start_from(self.phrase_start, self.phrase_floor)..]
    }

    /// Takes the talk since the last phrase: call it when the VAD says the
    /// owner paused. The turn goes on; the next phrase starts after this one.
    pub fn take_phrase(&mut self) -> Vec<f32> {
        let phrase = self.phrase().to_vec();
        self.phrase_start = None;
        self.phrase_floor = self.end();
        phrase
    }

    /// Asks the model whether the turn is over. Call it when the VAD says the
    /// owner stopped talking. On `Some`, the turn has ended and is cleared.
    pub fn analyze(&mut self) -> Result<Option<TurnEnd>, Error> {
        let from = self.segment_start();
        let len = self.buffer.len() - from;
        if len == 0 {
            return Ok(None);
        }
        let max = (self.params.max_duration_secs * SAMPLE_RATE as f32) as usize;
        let tail = &self.buffer[from + len.saturating_sub(max)..];
        let probability = self.model.probability(tail)?;
        if probability > self.params.threshold {
            let audio = self.buffer[from..].to_vec();
            let rest = self.phrase().to_vec();
            self.clear();
            Ok(Some(TurnEnd {
                audio,
                probability: Some(probability),
                rest,
            }))
        } else {
            Ok(None)
        }
    }

    /// Drops the open turn; audio keeps being collected for the next one.
    pub fn clear(&mut self) {
        self.speech_triggered = false;
        self.speech_start = None;
        self.silence = 0;
        self.phrase_start = None;
        let end = self.end();
        self.phrase_floor = end;
        self.buffer.clear();
        self.buffer_start = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Says "finished" for audio whose last sample is positive.
    struct LastSample;
    impl TurnModel for LastSample {
        fn probability(&mut self, audio: &[f32]) -> Result<f32, Error> {
            Ok(if *audio.last().unwrap() > 0.0 {
                0.9
            } else {
                0.1
            })
        }
    }

    fn detector() -> TurnDetector {
        TurnDetector::new(Box::new(LastSample), TurnParams::default())
    }

    #[test]
    fn keeps_half_a_second_before_speech() {
        let mut t = detector();
        assert!(t.append(&vec![0.0; 16_000], false).is_none());
        t.append(&vec![-0.1; 1600], true);
        t.append(&vec![1.0; 160], false);
        assert_eq!(t.segment().len(), 8000 + 1600 + 160);
        let end = t.analyze().unwrap().unwrap();
        assert_eq!(end.audio.len(), 9760);
        assert_eq!(end.probability, Some(0.9));
        assert!(!t.in_turn());
    }

    #[test]
    fn the_vad_start_time_adds_to_the_pre_speech() {
        let mut t = detector();
        t.set_vad_start_secs(0.2);
        t.append(&vec![0.0; 16_000], false);
        t.append(&vec![0.5; 1600], true);
        assert_eq!(t.segment().len(), 8000 + 3200 + 1600);
    }

    #[test]
    fn unfinished_stays_open_until_three_seconds_of_silence() {
        let mut t = detector();
        t.append(&vec![-0.1; 3200], true);
        assert!(t.analyze().unwrap().is_none());
        assert!(t.in_turn());
        let mut ended = None;
        for _ in 0..100 {
            if let Some(end) = t.append(&vec![-0.01; 512], false) {
                ended = Some(end);
                break;
            }
        }
        let end = ended.expect("silence ends the turn");
        assert_eq!(end.probability, None);
        assert!(end.audio.len() >= 3200 + 48_000);
    }

    #[test]
    fn talking_again_resets_the_silence() {
        let mut t = detector();
        t.append(&vec![-0.1; 1600], true);
        t.append(&vec![-0.01; 40_000], false);
        t.append(&vec![-0.1; 1600], true);
        assert!(t.append(&vec![-0.01; 40_000], false).is_none());
    }

    #[test]
    fn the_model_sees_at_most_eight_seconds() {
        use std::sync::{Arc, Mutex};
        struct Len(Arc<Mutex<usize>>);
        impl TurnModel for Len {
            fn probability(&mut self, audio: &[f32]) -> Result<f32, Error> {
                *self.0.lock().unwrap() = audio.len();
                Ok(1.0)
            }
        }
        let seen = Arc::new(Mutex::new(0));
        let mut t = TurnDetector::new(Box::new(Len(seen.clone())), TurnParams::default());
        t.append(&vec![0.2; 16_000 * 12], true);
        let end = t.analyze().unwrap().unwrap();
        // The model got 8 s; the transcript gets all 12.
        assert_eq!(*seen.lock().unwrap(), 16_000 * 8);
        assert_eq!(end.audio.len(), 16_000 * 12);
    }

    #[test]
    fn phrases_split_the_turn_at_each_pause() {
        let mut t = detector();
        t.append(&vec![0.0; 16_000], false);
        t.append(&vec![-0.1; 1600], true);
        t.append(&vec![-0.01; 3200], false);
        // The first phrase keeps half a second before it, like the turn.
        assert_eq!(t.take_phrase().len(), 8000 + 1600 + 3200);
        assert!(t.take_phrase().is_empty());
        t.append(&vec![-0.01; 9600], false);
        t.append(&vec![-0.2; 1600], true);
        t.append(&vec![-0.01; 3200], false);
        // The next one starts half a second before its words, after the last phrase.
        assert_eq!(t.take_phrase().len(), 8000 + 1600 + 3200);
        // A short pause: it starts where the last phrase ended.
        t.append(&vec![-0.01; 1600], false);
        t.append(&vec![-0.2; 1600], true);
        t.append(&vec![1.0; 160], false);
        let end = t.analyze().unwrap().unwrap();
        assert_eq!(end.rest.len(), 1600 + 1600 + 160);
        assert_eq!(
            end.audio.len(),
            8000 + 1600 + 3200 + 9600 + 1600 + 3200 + 1600 + 1600 + 160
        );
        // The next turn's first phrase starts after this turn.
        t.append(&vec![-0.1; 1600], true);
        t.append(&vec![1.0; 160], false);
        assert_eq!(t.take_phrase().len(), 1600 + 160);
    }

    #[test]
    fn a_turn_whose_phrases_were_taken_has_no_rest() {
        let mut t = detector();
        t.append(&vec![-0.1; 1600], true);
        t.append(&vec![1.0; 160], false);
        assert_eq!(t.take_phrase().len(), 1760);
        let end = t.analyze().unwrap().unwrap();
        assert!(end.rest.is_empty());
        assert_eq!(end.audio.len(), 1760);
    }

    #[test]
    fn audio_before_speech_does_not_grow_forever() {
        let mut t = detector();
        for _ in 0..1000 {
            t.append(&vec![0.0; 1600], false);
        }
        assert!(t.buffer.len() <= (11.5 * 16_000.0) as usize);
    }
}
