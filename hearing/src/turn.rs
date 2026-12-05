//! Whether the owner has finished their turn.
//!
//! Audio is kept from a little before the owner started talking. Each time the
//! VAD says they stopped, the silence is waited on until it reaches
//! `min_silence_secs` (0.8 s, the VAD's own 0.2 s included); only then does a
//! turn model (Smart Turn) look at the last 8 s and say whether the sentence
//! sounds finished, and it must be fairly sure (`threshold`, 0.7). If it is not,
//! the turn stays open until they talk again or stay silent for `stop_secs`
//! (3 s), which ends it anyway. This follows Pipecat's `BaseSmartTurn` and its
//! turn-analyzer stop strategy, counting time in samples instead of the clock so
//! it is the same on every run.
//!
//! Pipecat asks the model as soon as the VAD stops (0.2 s) and ends the turn
//! above 0.5. Japanese pauses after a clause ("〜で、") or a filler ("えっと")
//! often run longer than that and sound finished to the model, so the turn was
//! cut mid-sentence. The wait before asking is the same idea as LiveKit's
//! `endpointing.min_delay` (0.5 s by default, "raise it" when the agent cuts
//! users off mid-thought) and Pipecat's own speech-timeout strategy, which
//! waits 0.8 s in all (VAD 0.2 s + `user_speech_timeout` 0.6 s).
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
    /// Silence after the last word before the model is asked, the VAD's own
    /// stop time included. Shorter pauses are part of the turn.
    pub min_silence_secs: f32,
    /// The longest turn kept for transcription; older audio is dropped.
    pub max_turn_secs: f32,
}

impl Default for TurnParams {
    fn default() -> Self {
        Self {
            stop_secs: 3.0,
            pre_speech_ms: 500.0,
            max_duration_secs: 8.0,
            threshold: 0.7,
            min_silence_secs: 0.8,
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
    /// How long the owner had been silent when the turn ended (the VAD's stop
    /// time included).
    pub silence_secs: f32,
    /// The end of the turn not yet taken as a phrase ([`TurnDetector::take_phrase`]),
    /// from a little before its first word; empty when every phrase was taken.
    pub rest: Vec<f32>,
}

/// What a pause came to.
#[derive(Debug, Clone, PartialEq)]
pub enum TurnStep {
    /// The model was asked and does not think the turn is over: it stays open.
    Unfinished { probability: f32, silence_secs: f32 },
    /// The turn is over and cleared.
    Ended(TurnEnd),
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
    vad_stop_secs: f32,
    /// The VAD said the owner stopped and the model has not been asked about this pause yet.
    waiting: bool,
    /// The VAD hears what may be the owner talking again, not yet long enough to say so.
    resuming: bool,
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
            vad_stop_secs: 0.0,
            waiting: false,
            resuming: false,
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

    /// How long the VAD waits before it says talking stopped; that silence
    /// counts toward [`TurnParams::min_silence_secs`].
    pub fn set_vad_stop_secs(&mut self, secs: f32) {
        self.vad_stop_secs = secs;
    }

    /// Whether the VAD hears speech that has not lasted long enough to count
    /// as talking yet. While it does, the model is not asked: the owner may be
    /// going on after a pause, and the VAD says so only after its start time.
    pub fn set_resuming(&mut self, resuming: bool) {
        self.resuming = resuming;
    }

    /// The silence since the last word, the VAD's stop time included.
    fn silence_secs(&self) -> f32 {
        self.silence as f32 / SAMPLE_RATE as f32 + self.vad_stop_secs
    }

    /// Whether a turn is open (talking started and has not ended).
    pub fn in_turn(&self) -> bool {
        self.speech_triggered
    }

    fn end(&self) -> u64 {
        self.buffer_start + self.buffer.len() as u64
    }

    /// Adds audio. `talking` is the VAD's view of it. Asks the model once the
    /// pause the VAD reported ([`TurnDetector::stopped`]) is long enough, and
    /// ends the turn when silence alone has lasted `stop_secs`.
    pub fn append(&mut self, samples: &[f32], talking: bool) -> Result<Option<TurnStep>, Error> {
        let at = self.end();
        self.buffer.extend_from_slice(samples);
        let mut step = None;
        if talking {
            self.silence = 0;
            self.waiting = false;
            self.speech_triggered = true;
            self.speech_start.get_or_insert(at);
            self.phrase_start.get_or_insert(at);
        } else if self.speech_triggered {
            self.silence += samples.len() as u64;
            if self.silence as f32 >= self.params.stop_secs * SAMPLE_RATE as f32 {
                let silence_secs = self.silence_secs();
                let audio = self.segment().to_vec();
                let rest = self.phrase().to_vec();
                self.clear();
                return Ok(Some(TurnStep::Ended(TurnEnd {
                    audio,
                    probability: None,
                    silence_secs,
                    rest,
                })));
            }
            step = self.ask_when_due()?;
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
        Ok(step)
    }

    /// Call when the VAD says the owner stopped talking. The model is asked
    /// now if the silence is already `min_silence_secs`, or later from
    /// [`TurnDetector::append`], unless they talk again first.
    pub fn stopped(&mut self) -> Result<Option<TurnStep>, Error> {
        if !self.speech_triggered {
            return Ok(None);
        }
        self.waiting = true;
        self.ask_when_due()
    }

    fn ask_when_due(&mut self) -> Result<Option<TurnStep>, Error> {
        if !self.waiting
            || self.resuming
            || self.silence_secs() + 1e-4 < self.params.min_silence_secs
        {
            return Ok(None);
        }
        self.waiting = false;
        self.analyze()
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

    /// Asks the model now whether the turn is over. On [`TurnStep::Ended`],
    /// the turn has ended and is cleared.
    pub fn analyze(&mut self) -> Result<Option<TurnStep>, Error> {
        let from = self.segment_start();
        let len = self.buffer.len() - from;
        if len == 0 {
            return Ok(None);
        }
        let max = (self.params.max_duration_secs * SAMPLE_RATE as f32) as usize;
        let tail = &self.buffer[from + len.saturating_sub(max)..];
        let probability = self.model.probability(tail)?;
        let silence_secs = self.silence_secs();
        if probability > self.params.threshold {
            let audio = self.buffer[from..].to_vec();
            let rest = self.phrase().to_vec();
            self.clear();
            Ok(Some(TurnStep::Ended(TurnEnd {
                audio,
                probability: Some(probability),
                silence_secs,
                rest,
            })))
        } else {
            Ok(Some(TurnStep::Unfinished {
                probability,
                silence_secs,
            }))
        }
    }

    /// Drops the open turn; audio keeps being collected for the next one.
    pub fn clear(&mut self) {
        self.speech_triggered = false;
        self.speech_start = None;
        self.silence = 0;
        self.waiting = false;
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

    fn add(t: &mut TurnDetector, samples: &[f32], talking: bool) -> Option<TurnStep> {
        t.append(samples, talking).unwrap()
    }

    fn ended(step: Option<TurnStep>) -> TurnEnd {
        match step {
            Some(TurnStep::Ended(end)) => end,
            other => panic!("the turn did not end: {other:?}"),
        }
    }

    /// Says the same probability every time, and counts the times it was asked.
    struct Fixed(f32, std::sync::Arc<std::sync::atomic::AtomicUsize>);
    impl TurnModel for Fixed {
        fn probability(&mut self, _: &[f32]) -> Result<f32, Error> {
            self.1.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(self.0)
        }
    }

    fn fixed(probability: f32) -> (TurnDetector, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut t = TurnDetector::new(
            Box::new(Fixed(probability, asked.clone())),
            TurnParams::default(),
        );
        // The VAD says "stopped" after 0.2 s of silence, as Pipecat's does.
        t.set_vad_stop_secs(0.2);
        (t, asked)
    }

    fn asked(n: &std::sync::Arc<std::sync::atomic::AtomicUsize>) -> usize {
        n.load(std::sync::atomic::Ordering::Relaxed)
    }

    #[test]
    fn the_model_is_asked_only_after_0_8_s_of_silence() {
        let (mut t, n) = fixed(0.9);
        add(&mut t, &vec![0.3; 16_000], true);
        // The VAD stops 0.2 s after the last word: too soon to ask.
        assert!(t.stopped().unwrap().is_none());
        assert_eq!(asked(&n), 0);
        // 0.5 s more (0.7 s in all): still a pause within the turn.
        assert!(add(&mut t, &vec![0.0; 8000], false).is_none());
        assert_eq!(asked(&n), 0);
        // At 0.8 s the model is asked, once.
        let end = ended(add(&mut t, &vec![0.0; 1600], false));
        assert_eq!(asked(&n), 1);
        assert_eq!(end.probability, Some(0.9));
        assert!((end.silence_secs - 0.8).abs() < 0.01);
    }

    #[test]
    fn a_pause_shorter_than_0_8_s_keeps_the_turn_without_asking() {
        let (mut t, n) = fixed(0.9);
        add(&mut t, &vec![0.3; 16_000], true);
        t.stopped().unwrap();
        // "〜で、" then 0.6 s in all, and the owner goes on.
        add(&mut t, &vec![0.0; 6400], false);
        assert!(add(&mut t, &vec![0.3; 8000], true).is_none());
        assert_eq!(asked(&n), 0);
        assert!(t.in_turn());
        // The silence left over from that pause counts no more.
        assert!(add(&mut t, &vec![0.0; 9600], false).is_none());
        assert_eq!(asked(&n), 0);
    }

    #[test]
    fn a_probability_up_to_0_7_leaves_the_turn_open_until_three_seconds() {
        let (mut t, n) = fixed(0.7);
        add(&mut t, &vec![0.3; 16_000], true);
        t.stopped().unwrap();
        let step = add(&mut t, &vec![0.0; 9600], false);
        assert_eq!(
            step,
            Some(TurnStep::Unfinished {
                probability: 0.7,
                silence_secs: 0.8,
            })
        );
        // Asked once per pause, not again while the silence goes on.
        assert!(add(&mut t, &vec![0.0; 16_000], false).is_none());
        assert_eq!(asked(&n), 1);
        let end = ended(add(&mut t, &vec![0.0; 32_000], false));
        assert_eq!(end.probability, None);
        assert!(end.silence_secs >= 3.0);
    }

    #[test]
    fn a_long_vad_stop_is_asked_at_once() {
        let (mut t, n) = fixed(0.9);
        t.set_vad_stop_secs(1.0);
        add(&mut t, &vec![0.3; 16_000], true);
        ended(t.stopped().unwrap());
        assert_eq!(asked(&n), 1);
    }

    #[test]
    fn keeps_half_a_second_before_speech() {
        let mut t = detector();
        assert!(add(&mut t, &vec![0.0; 16_000], false).is_none());
        add(&mut t, &vec![-0.1; 1600], true);
        add(&mut t, &vec![1.0; 160], false);
        assert_eq!(t.segment().len(), 8000 + 1600 + 160);
        let end = ended(t.analyze().unwrap());
        assert_eq!(end.audio.len(), 9760);
        assert_eq!(end.probability, Some(0.9));
        assert!(!t.in_turn());
    }

    #[test]
    fn the_vad_start_time_adds_to_the_pre_speech() {
        let mut t = detector();
        t.set_vad_start_secs(0.2);
        add(&mut t, &vec![0.0; 16_000], false);
        add(&mut t, &vec![0.5; 1600], true);
        assert_eq!(t.segment().len(), 8000 + 3200 + 1600);
    }

    #[test]
    fn unfinished_stays_open_until_three_seconds_of_silence() {
        let mut t = detector();
        add(&mut t, &vec![-0.1; 3200], true);
        assert!(matches!(
            t.analyze().unwrap(),
            Some(TurnStep::Unfinished { .. })
        ));
        assert!(t.in_turn());
        let mut ended = None;
        for _ in 0..100 {
            if let Some(TurnStep::Ended(end)) = add(&mut t, &vec![-0.01; 512], false) {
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
        add(&mut t, &vec![-0.1; 1600], true);
        add(&mut t, &vec![-0.01; 40_000], false);
        add(&mut t, &vec![-0.1; 1600], true);
        assert!(add(&mut t, &vec![-0.01; 40_000], false).is_none());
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
        add(&mut t, &vec![0.2; 16_000 * 12], true);
        let end = ended(t.analyze().unwrap());
        // The model got 8 s; the transcript gets all 12.
        assert_eq!(*seen.lock().unwrap(), 16_000 * 8);
        assert_eq!(end.audio.len(), 16_000 * 12);
    }

    #[test]
    fn phrases_split_the_turn_at_each_pause() {
        let mut t = detector();
        add(&mut t, &vec![0.0; 16_000], false);
        add(&mut t, &vec![-0.1; 1600], true);
        add(&mut t, &vec![-0.01; 3200], false);
        // The first phrase keeps half a second before it, like the turn.
        assert_eq!(t.take_phrase().len(), 8000 + 1600 + 3200);
        assert!(t.take_phrase().is_empty());
        add(&mut t, &vec![-0.01; 9600], false);
        add(&mut t, &vec![-0.2; 1600], true);
        add(&mut t, &vec![-0.01; 3200], false);
        // The next one starts half a second before its words, after the last phrase.
        assert_eq!(t.take_phrase().len(), 8000 + 1600 + 3200);
        // A short pause: it starts where the last phrase ended.
        add(&mut t, &vec![-0.01; 1600], false);
        add(&mut t, &vec![-0.2; 1600], true);
        add(&mut t, &vec![1.0; 160], false);
        let end = ended(t.analyze().unwrap());
        assert_eq!(end.rest.len(), 1600 + 1600 + 160);
        assert_eq!(
            end.audio.len(),
            8000 + 1600 + 3200 + 9600 + 1600 + 3200 + 1600 + 1600 + 160
        );
        // The next turn's first phrase starts after this turn.
        add(&mut t, &vec![-0.1; 1600], true);
        add(&mut t, &vec![1.0; 160], false);
        assert_eq!(t.take_phrase().len(), 1600 + 160);
    }

    #[test]
    fn a_turn_whose_phrases_were_taken_has_no_rest() {
        let mut t = detector();
        add(&mut t, &vec![-0.1; 1600], true);
        add(&mut t, &vec![1.0; 160], false);
        assert_eq!(t.take_phrase().len(), 1760);
        let end = ended(t.analyze().unwrap());
        assert!(end.rest.is_empty());
        assert_eq!(end.audio.len(), 1760);
    }

    #[test]
    fn audio_before_speech_does_not_grow_forever() {
        let mut t = detector();
        for _ in 0..1000 {
            add(&mut t, &vec![0.0; 1600], false);
        }
        assert!(t.buffer.len() <= (11.5 * 16_000.0) as usize);
    }
}
