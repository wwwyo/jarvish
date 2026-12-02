//! When the owner starts and stops talking.
//!
//! A speech model scores each 32 ms window; a window counts as speech when the
//! score and the loudness are both high enough, and the state only changes
//! after enough windows in a row (0.2 s each way by default). This is the same
//! state machine as Pipecat's `VADAnalyzer` with `SileroVADAnalyzer`, including
//! when the model's recurrent state is reset.

use crate::volume::VolumeMeter;
use crate::{Error, SAMPLE_RATE};

/// Samples the speech model scores at once at 16 kHz (32 ms).
pub const WINDOW: usize = 512;

/// A model that says how likely a window of audio is speech.
pub trait SpeechModel: Send {
    /// The probability that `window` (exactly [`WINDOW`] samples, 16 kHz) is speech.
    fn probability(&mut self, window: &[f32]) -> Result<f32, Error>;
    /// Forgets what came before.
    fn reset(&mut self);
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VadParams {
    /// Lowest model probability that counts as speech.
    pub confidence: f32,
    /// Speech that lasts this long starts talking.
    pub start_secs: f32,
    /// Non-speech that lasts this long stops it.
    pub stop_secs: f32,
    /// Lowest loudness (0..1, see [`crate::volume`]) that counts as speech.
    pub min_volume: f32,
}

impl Default for VadParams {
    fn default() -> Self {
        Self {
            confidence: 0.7,
            start_secs: 0.2,
            stop_secs: 0.2,
            min_volume: 0.6,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadState {
    Quiet,
    Starting,
    Speaking,
    Stopping,
}

impl VadState {
    /// Whether the owner counts as talking (stopping still counts).
    pub fn talking(self) -> bool {
        matches!(self, VadState::Speaking | VadState::Stopping)
    }
}

/// What one window came to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VadWindow {
    pub state: VadState,
    pub probability: f32,
    pub volume: f32,
}

// The model's recurrent state drifts on long non-speech (music, noise) and then
// under-reports speech, so it is reset every couple of seconds, but only while
// the owner is clearly quiet: 5 windows in a row scored below 0.1.
const RESET_INTERVAL_SECS: f32 = 2.0;
const RESET_MAX_CONFIDENCE: f32 = 0.1;
const RESET_LOW_WINDOWS: u32 = 5;

pub struct Vad {
    model: Box<dyn SpeechModel>,
    params: VadParams,
    pending: Vec<f32>,
    volume: VolumeMeter,
    state: VadState,
    start_windows: u32,
    stop_windows: u32,
    starting: u32,
    stopping: u32,
    since_reset: u32,
    low_windows: u32,
}

impl Vad {
    pub fn new(model: Box<dyn SpeechModel>, params: VadParams) -> Self {
        let window_secs = WINDOW as f32 / SAMPLE_RATE as f32;
        Self {
            model,
            params,
            pending: Vec::with_capacity(WINDOW * 2),
            volume: VolumeMeter::new(),
            state: VadState::Quiet,
            start_windows: (params.start_secs / window_secs).round() as u32,
            stop_windows: (params.stop_secs / window_secs).round() as u32,
            starting: 0,
            stopping: 0,
            since_reset: 0,
            low_windows: 0,
        }
    }

    pub fn params(&self) -> VadParams {
        self.params
    }

    pub fn state(&self) -> VadState {
        self.state
    }

    /// The last smoothed microphone level, 0..1.
    pub fn volume(&self) -> f32 {
        self.volume.level()
    }

    /// Feeds audio of any length; returns each whole window it completed, with
    /// that window's samples.
    pub fn push(&mut self, samples: &[f32]) -> Result<Vec<(VadWindow, Vec<f32>)>, Error> {
        self.pending.extend_from_slice(samples);
        let mut out = Vec::new();
        while self.pending.len() >= WINDOW {
            let window: Vec<f32> = self.pending.drain(..WINDOW).collect();
            let result = self.window(&window)?;
            out.push((result, window));
        }
        Ok(out)
    }

    /// Scores exactly one window.
    pub fn window(&mut self, window: &[f32]) -> Result<VadWindow, Error> {
        let probability = self.model.probability(window)?;
        let before = self.state;
        self.maybe_reset(probability, before);
        let volume = self.volume.update(window);
        let speech = probability >= self.params.confidence && volume >= self.params.min_volume;

        use VadState::*;
        if speech {
            match self.state {
                Quiet => {
                    self.state = Starting;
                    self.starting = 1;
                }
                Starting => self.starting += 1,
                Stopping => {
                    self.state = Speaking;
                    self.stopping = 0;
                }
                Speaking => {}
            }
        } else {
            match self.state {
                Starting => {
                    self.state = Quiet;
                    self.starting = 0;
                }
                Speaking => {
                    self.state = Stopping;
                    self.stopping = 1;
                }
                Stopping => self.stopping += 1,
                Quiet => {}
            }
        }
        if self.state == Starting && self.starting >= self.start_windows {
            self.state = Speaking;
            self.starting = 0;
        }
        if self.state == Stopping && self.stopping >= self.stop_windows {
            self.state = Quiet;
            self.stopping = 0;
        }
        Ok(VadWindow {
            state: self.state,
            probability,
            volume,
        })
    }

    fn maybe_reset(&mut self, probability: f32, state_before: VadState) {
        self.since_reset += 1;
        if probability < RESET_MAX_CONFIDENCE {
            self.low_windows += 1;
        } else {
            self.low_windows = 0;
        }
        if (self.since_reset as usize * WINDOW) as f32 >= RESET_INTERVAL_SECS * SAMPLE_RATE as f32
            && state_before == VadState::Quiet
            && self.low_windows >= RESET_LOW_WINDOWS
        {
            self.model.reset();
            self.since_reset = 0;
        }
    }

    /// Back to quiet, with the model's memory cleared.
    pub fn reset(&mut self) {
        self.model.reset();
        self.pending.clear();
        self.state = VadState::Quiet;
        self.starting = 0;
        self.stopping = 0;
        self.since_reset = 0;
        self.low_windows = 0;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// A model that calls a window speech when its first sample is positive,
    /// and counts resets.
    pub struct SignModel {
        pub resets: Arc<Mutex<u32>>,
    }

    impl SpeechModel for SignModel {
        fn probability(&mut self, window: &[f32]) -> Result<f32, Error> {
            Ok(if window[0] > 0.0 { 0.95 } else { 0.02 })
        }
        fn reset(&mut self) {
            *self.resets.lock().unwrap() += 1;
        }
    }

    /// Loud enough to pass the volume gate, marked as speech by [`SignModel`].
    pub fn speech(windows: usize) -> Vec<f32> {
        (0..windows * WINDOW)
            .map(|i| if i % 2 == 0 { 0.5 } else { -0.5 })
            .collect()
    }

    pub fn silence(windows: usize) -> Vec<f32> {
        vec![0.0; windows * WINDOW]
    }

    fn vad() -> (Vad, Arc<Mutex<u32>>) {
        let resets = Arc::new(Mutex::new(0));
        (
            Vad::new(
                Box::new(SignModel {
                    resets: resets.clone(),
                }),
                VadParams::default(),
            ),
            resets,
        )
    }

    fn states(vad: &mut Vad, audio: &[f32]) -> Vec<VadState> {
        vad.push(audio)
            .unwrap()
            .into_iter()
            .map(|(w, _)| w.state)
            .collect()
    }

    #[test]
    fn speech_starts_after_six_windows_and_stops_after_six() {
        let (mut vad, _) = vad();
        // The volume needs 0.4 s to read anything, so prime it with speech-level sound.
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5; // first sample negative: not speech to the model
        }
        assert!(
            states(&mut vad, &warm)
                .iter()
                .all(|s| *s == VadState::Quiet)
        );

        let got = states(&mut vad, &speech(6));
        assert_eq!(got[..5], [VadState::Starting; 5]);
        assert_eq!(got[5], VadState::Speaking);

        let got = states(&mut vad, &silence(6));
        assert_eq!(got[..5], [VadState::Stopping; 5]);
        assert_eq!(got[5], VadState::Quiet);
    }

    #[test]
    fn a_short_blip_does_not_start() {
        let (mut vad, _) = vad();
        states(&mut vad, &speech(20));
        states(&mut vad, &silence(10));
        let got = states(&mut vad, &[speech(3), silence(4)].concat());
        assert!(
            got.iter()
                .all(|s| matches!(s, VadState::Quiet | VadState::Starting)),
            "{got:?}"
        );
        assert_eq!(*got.last().unwrap(), VadState::Quiet);
    }

    #[test]
    fn quiet_speech_is_not_speech() {
        let (mut vad, _) = vad();
        let soft: Vec<f32> = speech(30).into_iter().map(|s| s * 0.0001).collect();
        assert!(
            states(&mut vad, &soft)
                .iter()
                .all(|s| *s == VadState::Quiet)
        );
    }

    #[test]
    fn the_model_is_reset_during_long_quiet_only() {
        let (mut vad, resets) = vad();
        // 2 s of speech: no reset while talking.
        states(&mut vad, &speech(63));
        assert_eq!(*resets.lock().unwrap(), 0);
        // Then quiet: a reset once due and clearly quiet, then about every 2 s.
        states(&mut vad, &silence(63 * 3));
        let n = *resets.lock().unwrap();
        assert!((2..=3).contains(&n), "{n} resets");
    }

    #[test]
    fn odd_sized_chunks_are_windowed() {
        let (mut vad, _) = vad();
        let audio = speech(10);
        let mut windows = 0;
        for chunk in audio.chunks(320) {
            windows += vad.push(chunk).unwrap().len();
        }
        assert_eq!(windows, 10);
    }
}
